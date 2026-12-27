//! WASAPI loopback stays in one worker. Only a tag and 32 band levels cross
//! the thread boundary. Dropping the receiver ends capture on disconnect.
use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::watch;
use windows::Win32::{
    Media::{
        Audio::*, KernelStreaming::KSDATAFORMAT_SUBTYPE_PCM,
        Multimedia::KSDATAFORMAT_SUBTYPE_IEEE_FLOAT,
    },
    System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    },
};
const N: usize = 2048;
const BANDS: usize = 32;
const TAG: u8 = 1;
const FRAME: Duration = Duration::from_millis(50);

struct Analyzer {
    fft: Arc<dyn Fft<f32>>,
    scratch: Vec<Complex32>,
    samples: [f32; N],
    window: [f32; N],
    cursor: usize,
    bands: [usize; N / 2],
    data: Vec<Complex32>,
}
impl Analyzer {
    fn new(rate: u32) -> Self {
        let fft = FftPlanner::new().plan_fft_forward(N);
        let upper = 16000_f32.min(rate as f32 / 2.);
        let bands = std::array::from_fn(|i| {
            let hz = i as f32 * rate as f32 / N as f32;
            if hz < 35. || hz >= upper {
                return BANDS;
            }
            ((hz / 35.).ln() / (upper / 35.).ln() * BANDS as f32) as usize
        });
        Self {
            scratch: vec![Complex32::default(); fft.get_inplace_scratch_len()],
            fft,
            samples: [0.; N],
            cursor: 0,
            bands,
            data: vec![Complex32::default(); N],
            window: std::array::from_fn(|i| {
                0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / N as f32).cos()
            }),
        }
    }
    fn push(&mut self, sample: f32) {
        self.samples[self.cursor] = sample;
        self.cursor = (self.cursor + 1) % N;
    }
    fn levels(&mut self) -> Vec<u8> {
        for (i, bin) in self.data.iter_mut().enumerate() {
            *bin = Complex32::new(self.samples[(self.cursor + i) % N] * self.window[i], 0.);
        }
        self.fft
            .process_with_scratch(&mut self.data, &mut self.scratch);
        let mut peaks = [0f32; BANDS];
        for (&index, bin) in self.bands.iter().zip(&self.data) {
            if let Some(peak) = peaks.get_mut(index) {
                *peak = peak.max(bin.norm_sqr());
            }
        }
        let mut frame = vec![TAG; BANDS + 1];
        for (level, peak) in frame[1..].iter_mut().zip(peaks) {
            let db = 20. * (peak.sqrt() * 4. / N as f32).log10();
            *level = ((db + 72.) * (255. / 72.)).clamp(0., 255.) as u8;
        }
        frame
    }
}

#[derive(Clone, Copy)]
struct Format {
    rate: u32,
    channels: usize,
    bytes: usize,
    float: bool,
}
impl Format {
    // GetMixFormat returns WAVEFORMATEX followed by cbSize extension bytes.
    unsafe fn parse(ptr: *const WAVEFORMATEX) -> Option<Self> {
        let w = unsafe { ptr.as_ref() }?;
        let channels = w.nChannels as usize;
        let bytes = w.wBitsPerSample as usize / 8;
        let rate = w.nSamplesPerSec;
        if !(1..=32).contains(&channels)
            || !(8000..=384000).contains(&rate)
            || channels * bytes != w.nBlockAlign as usize
        {
            return None;
        }
        let tag = match w.wFormatTag {
            0xfffe if w.cbSize >= 22 => {
                let subtype = unsafe { (*ptr.cast::<WAVEFORMATEXTENSIBLE>()).SubFormat };
                if subtype == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT {
                    3
                } else if subtype == KSDATAFORMAT_SUBTYPE_PCM {
                    1
                } else {
                    return None;
                }
            }
            tag => tag,
        };
        if !matches!((tag, w.wBitsPerSample), (3, 32) | (1, 16 | 24 | 32)) {
            return None;
        }
        Some(Self {
            rate: w.nSamplesPerSec,
            channels,
            bytes,
            float: tag == 3,
        })
    }
    fn mono(self, frame: &[u8]) -> f32 {
        let mut total = 0.;
        for sample in frame.chunks_exact(self.bytes) {
            total += if self.float {
                f32::from_le_bytes(sample.try_into().unwrap())
            } else {
                let mut raw = [0; 4];
                raw[4 - self.bytes..].copy_from_slice(sample);
                i32::from_le_bytes(raw) as f32 / 2147483648.
            };
        }
        total / self.channels as f32
    }
}
struct Capture {
    audio: IAudioClient,
    reader: IAudioCaptureClient,
    format: Format,
    analyzer: Analyzer,
    last_packet: Instant,
}
impl Drop for Capture {
    fn drop(&mut self) {
        unsafe {
            let _ = self.audio.Stop();
        }
    }
}
impl Capture {
    fn start() -> Option<Self> {
        unsafe {
            let devices: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let endpoint = devices.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
            let audio: IAudioClient = endpoint.Activate(CLSCTX_ALL, None).ok()?;
            let ptr = audio.GetMixFormat().ok()?;
            let format = Format::parse(ptr).filter(|_| {
                audio
                    .Initialize(
                        AUDCLNT_SHAREMODE_SHARED,
                        AUDCLNT_STREAMFLAGS_LOOPBACK,
                        1_000_000,
                        0,
                        ptr,
                        None,
                    )
                    .is_ok()
            });
            CoTaskMemFree(Some(ptr.cast()));
            let format = format?;
            let reader = audio.GetService().ok()?;
            let analyzer = Analyzer::new(format.rate);
            audio.Start().ok()?;
            Some(Self {
                audio,
                reader,
                analyzer,
                format,
                last_packet: Instant::now(),
            })
        }
    }
    fn poll(&mut self) -> windows::core::Result<()> {
        let stride = self.format.bytes * self.format.channels;
        unsafe {
            for _ in 0..32 {
                if self.reader.GetNextPacketSize()? == 0 {
                    break;
                }
                let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0, 0);
                self.reader
                    .GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
                if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                    for _ in 0..frames.min(N as u32) {
                        self.analyzer.push(0.);
                    }
                } else {
                    // WASAPI owns frames * nBlockAlign bytes until ReleaseBuffer.
                    let bytes = std::slice::from_raw_parts(data, frames as usize * stride);
                    for frame in bytes.chunks_exact(stride) {
                        self.analyzer.push(self.format.mono(frame));
                    }
                }
                self.reader.ReleaseBuffer(frames)?;
                self.last_packet = Instant::now();
            }
        }
        if self.last_packet.elapsed() > Duration::from_millis(90) {
            self.analyzer.samples.fill(0.);
        }
        Ok(())
    }
}

pub fn subscribe() -> watch::Receiver<Vec<u8>> {
    let (tx, rx) = watch::channel(Vec::new());
    let sender = tx.clone();
    if std::thread::Builder::new()
        .name("spectrum".into())
        .spawn(move || {
            if unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_err() {
                sender.send_replace(vec![TAG]);
                return;
            }
            while !sender.is_closed() {
                if let Some(mut stream) = Capture::start() {
                    let mut tick = Instant::now() + FRAME;
                    while !sender.is_closed() && stream.poll().is_ok() {
                        if Instant::now() >= tick {
                            sender.send_replace(stream.analyzer.levels());
                            tick = Instant::now() + FRAME;
                        }
                        std::thread::sleep(Duration::from_millis(10));
                    }
                }
                if sender.is_closed() {
                    break;
                }
                sender.send_replace(vec![TAG]);
                for _ in 0..30 {
                    if sender.is_closed() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
            unsafe {
                CoUninitialize();
            }
        })
        .is_err()
    {
        tx.send_replace(vec![TAG]);
    }
    rx
}

#[test]
fn spectrum_silence_and_tone() {
    let mut analyzer = Analyzer::new(48000);
    let silence = analyzer.levels();
    assert_eq!(silence.len(), 33);
    assert_eq!(silence[0], TAG);
    assert!(silence[1..].iter().all(|n| *n == 0));
    for i in 0..N {
        analyzer.push((std::f32::consts::TAU * i as f32 / 48.).sin() * 0.5);
    }
    let frame = analyzer.levels();
    let (band, level) = frame[1..]
        .iter()
        .enumerate()
        .max_by_key(|(_, x)| **x)
        .unwrap();
    assert_eq!(band, 17);
    assert!(*level > 220);
}
#[test]
fn downmixes_pcm_and_float() {
    let f = Format {
        rate: 48000,
        channels: 2,
        bytes: 2,
        float: false,
    };
    assert_eq!(f.mono(&[0, 64, 0, 128]), -0.25);
    let f = Format {
        bytes: 4,
        float: true,
        ..f
    };
    assert_eq!(f.mono(&[0, 0, 128, 63, 0, 0, 0, 0]), 0.5);
}
