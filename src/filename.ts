export function mp3Filename(title = "audioflow") {
  let name = title
    .normalize("NFC")
    .replace(/\.(mp4|m4a|mp3)$/i, "")
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  name =
    Array.from(name)
      .slice(0, 120)
      .join("")
      .replace(/[. ]+$/g, "") || "audioflow";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
    name = "_" + name;
  return name + ".mp3";
}
export function disposition(name: string) {
  return (
    "attachment; filename=\"audioflow.mp3\"; filename*=UTF-8''" +
    encodeURIComponent(name).replace(
      /['()*]/g,
      (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
    )
  );
}
