// Placeholder for a saved tab whose address Firefox won't let extensions open (file:, data:, about:config, ...).
// The original address lives in this page's URL, so the workspace never loses it.
const params = new URLSearchParams(location.search);
const url = params.get("url") || "";
const title = params.get("title") || url;

document.title = title;
document.getElementById("title").textContent = title;

const input = document.getElementById("url");
input.value = url;

document.getElementById("copy").addEventListener("click", async () => {
  input.select();
  try {
    await navigator.clipboard.writeText(url);
  } catch (e) {
    document.execCommand("copy");
  }
  document.getElementById("copy").textContent = "Copied";
});
