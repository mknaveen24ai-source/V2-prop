// Applied before first paint (render-blocking in <head>) so the stored theme never flashes.
// External file, not inline, so the Content-Security-Policy can forbid inline scripts (S-04).
try {
  document.documentElement.dataset.theme =
    localStorage.getItem("propfirm-theme") === "light" ? "light" : "dark";
} catch {
  document.documentElement.dataset.theme = "dark";
}
