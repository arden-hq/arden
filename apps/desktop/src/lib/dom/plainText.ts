/** A trailing `<br>` is Chrome's placeholder that keeps the last line
 *  editable, not content: "text<br>" is "text", "text<br><br>" is "text\n",
 *  and a lone `<br>` is empty. */
export function readPlainText(root: HTMLElement): string {
  let out = "";
  let lastWasBr = false;
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? "";
      out += value;
      if (value.length > 0) lastWasBr = false;
      return;
    }
    if (node.nodeName === "BR") {
      out += "\n";
      lastWasBr = true;
      return;
    }
    node.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);
  return lastWasBr ? out.slice(0, -1) : out;
}
