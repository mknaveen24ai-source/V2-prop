// Applied before first paint (render-blocking in <head>) so the stored theme never flashes.
// External file, not inline, so the Content-Security-Policy can forbid inline scripts (S-04).
try {
  const storedTheme = localStorage.getItem("propfirm-theme");
  const initialTheme = storedTheme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = initialTheme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", initialTheme === "light" ? "#f5f8f6" : "#060708");
} catch {
  document.documentElement.dataset.theme = "dark";
}
