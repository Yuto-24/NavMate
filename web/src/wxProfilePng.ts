import style from "./components/WxRouteProfile.css?inline";
import type { PlatformFile } from "./platform";
import { projectExportFilename } from "./projectExportFilename";

export async function wxProfilePng(plot: SVGSVGElement, name: string, labels: string[]): Promise<PlatformFile> {
  const { width, height } = plot.viewBox.baseVal;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("wx-profile-chart");
  svg.dataset.moisture = plot.closest("figure")?.dataset.moisture;
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const css = document.createElementNS(svg.namespaceURI, "style");
  css.textContent = style;
  svg.append(css, plot.cloneNode(true));
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = (height + labels.length * 20 + 12) * 2;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(2, 2);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 30, width, height);
  ctx.fillStyle = "#253b47";
  labels.forEach((text, i) => {
    ctx.font = i ? "11px sans-serif" : "bold 13px sans-serif";
    ctx.fillText(text, 8, i ? height + 26 + i * 20 : 19, width - 16);
  });
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
    data => data ? resolve(data) : reject(new Error("保存に失敗しました。再度お試しください。")), "image/png"));
  return { name: projectExportFilename(name, "profile"), mediaType: "image/png",
    content: new Uint8Array(await blob.arrayBuffer()) };
}
