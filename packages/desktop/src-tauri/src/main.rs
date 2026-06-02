// SCAFFOLD ONLY — Tome desktop shell launcher (Tauri v2).
//
// Thin entry point: delegates to the library's run(). The `windows_subsystem`
// attribute suppresses the console window in release builds on Windows.
// Building this binary is DEFERRED — see ../README.md for the steps.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tome_desktop_lib::run()
}
