// SCAFFOLD ONLY — Tome desktop shell app logic (Tauri v2).
//
// This is the canonical Tauri v2 `run()` entry. It builds the default app from
// `tauri.conf.json` (which points `frontendDist` at the shared web viewer bundle,
// ../../viewer/public) and runs the window. No build is performed in this scaffold;
// compiling this requires the Rust toolchain + @tauri-apps/cli (see ../README.md).

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running the Tome desktop application");
}
