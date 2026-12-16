// Images a tool result carries (a Read of a .png, an MCP screenshot): only references come with the transcript; the
// bytes are fetched from the block's transcript (Bridge.toolImage) when the row is opened, fit to the column, and a
// click shows one full size.
import { createContext, useContext, useEffect, useRef, useState } from "react";

import type { ToolImage } from "../../shared/effort";
import { api } from "../../lib/api";

/** The block whose transcript the chat shows: its tool images are read from there. */
export const ToolImageBlockContext = createContext<string | null>(null);

const loaded = new Map<string, Promise<string>>(); // block\ntool\nindex → data URL, while the app runs

function ToolImageView({ blockId, image }: { blockId: string; image: ToolImage }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const key = `${blockId}\n${image.tool}\n${image.index}`;
    let p = loaded.get(key);
    if (!p) loaded.set(key, (p = api.toolImage
      ? api.toolImage(blockId, image.tool, image.index)
      : Promise.reject(Error("open this chat in the Effort desktop app to see it"))));
    let live = true;
    p.then(
      (url) => live && setSrc(url),
      (e: unknown) => {
        loaded.delete(key);
        if (live) setFailed(String((e as Error)?.message ?? e));
      },
    );
    return () => {
      live = false;
    };
  }, [blockId, image.tool, image.index]);
  if (failed) return <p className="text-xs text-muted-foreground">Image not available: {failed}</p>;
  if (!src) return <div className="h-24 w-full max-w-sm animate-pulse rounded-md bg-muted/60" aria-label="Loading image" />;
  return (
    <>
      <button type="button" className="block max-w-full cursor-zoom-in" onClick={() => dialog.current?.showModal()} aria-label="Open full size">
        <img src={src} alt="" data-tool-image className="block h-auto max-h-[60vh] max-w-full rounded-md border border-border/65" />
      </button>
      <dialog
        ref={dialog}
        onClick={() => dialog.current?.close()}
        className="m-auto max-h-[95vh] max-w-[95vw] cursor-zoom-out bg-transparent p-0 backdrop:bg-black/80"
      >
        <img src={src} alt="" className="block max-h-[95vh] max-w-[95vw] object-contain" />
      </dialog>
    </>
  );
}

export function ToolImages({ images }: { images: ReadonlyArray<ToolImage> }) {
  const blockId = useContext(ToolImageBlockContext);
  if (!blockId) return null;
  return (
    <div className="flex flex-col gap-2 py-1">
      {images.map((image) => (
        <ToolImageView key={`${image.tool}:${image.index}`} blockId={blockId} image={image} />
      ))}
    </div>
  );
}
