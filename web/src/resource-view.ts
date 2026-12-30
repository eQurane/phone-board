import { createContext, useContext, useEffect, useState } from 'react';
import { isFont } from './widgets';

type Load = (key: string) => Promise<Blob>;
export const ResourceLoader = createContext<Load | null>(null);
type View = { key: string; url?: string; family?: string; failed?: boolean };

// Editor requests need authorization. Android serves verified files from its local WebView origin.
async function loadView(key: string, load: Load | null) {
  const url = load ? URL.createObjectURL(await load(key)) : '/resources/' + key;
  const release = () => { if (load) URL.revokeObjectURL(url); };
  if (!isFont(key)) return { view:{key,url}, release };
  const family = 'PB' + key.split('.')[0];
  try {
    const face = await new FontFace(family, 'url("' + url + '")').load();
    document.fonts.add(face);
    return { view:{key,family}, release:() => document.fonts.delete(face) };
  } finally {
    release();
  }
}

const active = new Map<string,{ count: number; ready: ReturnType<typeof loadView> }>();
export function useResource(key?: string) {
  const load = useContext(ResourceLoader);
  const [view, show] = useState<View>();
  useEffect(() => {
    if (!key) return;
    const entry = active.get(key) ?? { count:0, ready:loadView(key,load) };
    active.set(key,entry);
    entry.count++;
    let mounted = true;
    entry.ready.then(result => { if (mounted) show(result.view); },
      () => { if (mounted) show({key,failed:true}); });
    return () => {
      mounted = false;
      if (--entry.count === 0) {
        active.delete(key);
        void entry.ready.then(result => result.release(), () => {});
      }
    };
  }, [key,load]);
  return view?.key === key ? view : undefined;
}
