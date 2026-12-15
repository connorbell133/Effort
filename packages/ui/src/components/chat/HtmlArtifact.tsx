import { useEffect, useRef, useState } from "react";

/** The sandbox has an opaque origin, so delivery uses the specific frame window and a wildcard target origin. */
export function HtmlArtifact({ html, title, className }: { html: string; title: string; className: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage(html, "*");
  }, [html, ready]);
  return (
    <iframe
      ref={frame}
      title={title}
      src={location.protocol === "file:" ? new URL("artifact-preview.html", document.baseURI).href : "/artifact-preview.html"}
      sandbox="allow-scripts allow-downloads"
      referrerPolicy="no-referrer"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      onLoad={() => setReady(true)}
      className={className}
    />
  );
}
