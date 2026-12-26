//! Временный каталог теста: свой у каждого, удаляется в конце.

use std::path::PathBuf;

pub struct TestDir(PathBuf);

impl TestDir {
    pub fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("mc-show-{name}-{}", crate::random::hex(6)));
        std::fs::create_dir_all(&dir).expect("временный каталог");
        Self(dir)
    }

    pub fn path(&self, name: &str) -> String {
        self.0.join(name).to_string_lossy().into_owned()
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
