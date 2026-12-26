fn main() {
    println!("cargo:rerun-if-changed=../web/dist/editor");
    assert!(
        std::path::Path::new("../web/dist/editor/index.html").exists(),
        "Build web/ before cargo build"
    );
}
