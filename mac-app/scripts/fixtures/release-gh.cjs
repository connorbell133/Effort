#!/usr/bin/env node
// Offline release state persists across separate gh processes, just as it does across job retries.
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { basename } = require("node:path");

const [group, command, target, ...args] = process.argv.slice(2);
const tag = process.env.GITHUB_REF_NAME;
const state = JSON.parse(readFileSync("release.json"));
const save = () => writeFileSync("release.json", JSON.stringify(state));
function publish() {
  state.release.isDraft = false;
  save();
}

if (group === "api" && command === "--paginate" && target === "repos/owner/repo/releases") {
  if (process.env.FAIL === "lookup") process.exit(1);
  console.log(JSON.stringify(state.release ? [{ tag_name: tag, draft: state.release.isDraft }] : []));
  if (process.env.PUBLISH === "after-list") publish();
} else if (group === "release" && target === tag) {
  switch (command) {
    case "create":
      if (state.release || !args.includes("--draft") || !args.includes("--verify-tag")) process.exit(1);
      state.release = { tagName: tag, isDraft: true, assets: [] };
      state.creates++;
      save();
      break;
    case "view":
      if (process.env.FAIL === "view") process.exit(1);
      console.log(JSON.stringify(state.release));
      if (process.env.PUBLISH === "after-view") {
        state.views = (state.views || 0) + 1;
        save();
        if (state.views === 2) publish();
      }
      break;
    case "upload": {
      state.uploads++;
      save();
      const name = basename(args[0]);
      if (args.length !== 1 || state.release.assets.some(asset => asset.name === name)) process.exit(1);
      if (process.env.FAIL === "transfer") process.exit(1);
      const bytes = readFileSync(args[0]);
      const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
      state.release.assets.push({ name, state: "uploaded", digest, bytes: bytes.toString() });
      save();
      if (process.env.FAIL === "lost-response") process.exit(1);
      break;
    }
    default: process.exit(1);
  }
} else {
  process.exit(1);
}
