// The general pasteboard, saved whole and put back: every item and every type's bytes.
// osascript -l JavaScript pasteboard.js save FILE | restore FILE | digest
// A proof that pastes or copies through the system pasteboard saves it first and restores it after, then
// compares digests: nothing the person had copied is lost or changed. The saved file is the person's data:
// keep it in the stage (mode 0600) and delete it with the stage.
ObjC.import("AppKit");
ObjC.import("Foundation");
function snapshot() {
  const board = $.NSPasteboard.generalPasteboard;
  const items = board.pasteboardItems;
  const out = [];
  for (let i = 0; i < (items.isNil() ? 0 : items.count); i++) {
    const item = items.objectAtIndex(i);
    const types = item.types;
    const entry = [];
    for (let j = 0; j < types.count; j++) {
      const type = types.objectAtIndex(j);
      const data = item.dataForType(type);
      entry.push([ObjC.unwrap(type), data.isNil() ? null : ObjC.unwrap(data.base64EncodedStringWithOptions(0))]);
    }
    out.push(entry);
  }
  return out;
}
function digest(items) {
  const text = $.NSString.alloc.initWithUTF8String(JSON.stringify(items));
  // Not a secret digest: a fingerprint to compare before and after, printed instead of the contents.
  let h = 2166136261;
  const s = ObjC.unwrap(text);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return { items: items.length, types: items.map(i => i.map(([t]) => t)), fnv1a: h.toString(16) };
}
function run(argv) {
  const [verb, file] = argv;
  if (verb === "digest") return JSON.stringify(digest(snapshot()));
  if (verb === "save") {
    const items = snapshot();
    $.NSString.alloc.initWithUTF8String(JSON.stringify(items)).writeToFileAtomicallyEncodingError(file, true, $.NSUTF8StringEncoding, null);
    $.NSFileManager.defaultManager.setAttributesOfItemAtPathError($({ NSFilePosixPermissions: 0o600 }), file, null);
    return JSON.stringify(digest(items));
  }
  if (verb === "restore") {
    const items = JSON.parse(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(file, $.NSUTF8StringEncoding, null)));
    const board = $.NSPasteboard.generalPasteboard;
    board.clearContents;
    const objects = $.NSMutableArray.array;
    for (const entry of items) {
      const item = $.NSPasteboardItem.alloc.init;
      for (const [type, data] of entry)
        if (data !== null) item.setDataForType($.NSData.alloc.initWithBase64EncodedStringOptions(data, 0), type);
      objects.addObject(item);
    }
    if (items.length) board.writeObjects(objects);
    return JSON.stringify(digest(snapshot()));
  }
  throw Error("usage: save FILE | restore FILE | digest");
}
