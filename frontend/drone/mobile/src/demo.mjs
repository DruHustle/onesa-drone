// The open web demo: sample data, no account. It opens in the browser.
export const demoAddress = "https://drone.onesa.eu/demo";

/** If no browser opens, the address is shown, so it can be typed in by hand. */
export async function openDemo(openURL, alert) {
  try {
    await openURL(demoAddress);
  } catch {
    alert("Page not opened", "Open " + demoAddress + " in your browser.");
  }
}
