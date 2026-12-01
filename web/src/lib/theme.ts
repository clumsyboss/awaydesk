export function followSystemTheme() {
  const dark = window.matchMedia("(prefers-color-scheme: dark)")
  const apply = () => {
    document.documentElement.classList.toggle("dark", dark.matches)
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", getComputedStyle(document.body).backgroundColor)
  }
  apply()
  dark.addEventListener("change", apply)
}
