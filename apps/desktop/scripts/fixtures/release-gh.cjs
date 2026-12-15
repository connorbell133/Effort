#!/usr/bin/env node
// Offline release state persists across separate gh processes, just as it does across job retries.
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { basename } = require("node:path");

const [group, command, target, ...args] = process.argv.slice(2);
const tag = process.env.RELEASE_TAG;
const state = JSON.parse(readFileSync("release.json"));
const save = () => writeFileSync("release.json", JSON.stringify(state));
function publish() {
  state.release.isDraft = false;
  save();
}

if (group === "api" && command === "--paginate" && target === "--slurp" && args[0] === "repos/owner/repo/releases") {
  console.log(JSON.stringify([state.release ? [{ tag_name: tag }] : []]));
} else if (group === "api" && command === "--paginate" && target === "repos/owner/repo/releases") {
  if (process.env.FAIL === "lookup") process.exit(1);
  console.log(JSON.stringify(state.release ? [{ tag_name: tag, draft: state.release.isDraft }] : []));
  if (process.env.PUBLISH === "after-list") publish();
} else if (group === "api" && command === "--method" && target === "PATCH") {
  if (args.join(" ") !== "repos/owner/repo/releases/18 -F draft=false -F prerelease=true -f make_latest=false" ||
      state.release.databaseId !== 18 || process.env.FAIL === "publish") process.exit(1);
  if (process.env.FAIL === "edit-before-publish") state.release.assets.push({name: "extra.dmg"});
  publish();
  if (process.env.FAIL === "lost-publish") process.exit(1);
} else if (group === "api" && command === "--method" && target === "POST") {
  const name = basename(args[3]);
  if (args[0] !== "-H" || args[1] !== "Content-Type: application/octet-stream" || args[2] !== "--input" ||
      args[4] !== `https://uploads.github.com/repos/owner/repo/releases/${state.release.databaseId}/assets?name=${name}`) process.exit(1);
  execFileSync(process.execPath, [__filename, "release", "upload", tag, args[3]], {stdio: "inherit"});
} else if (group === "release" && target === tag) {
  switch (command) {
    case "create":
      if (state.release || !args.includes("--draft") || !args.includes("--verify-tag")) process.exit(1);
      if (process.env.FAIL === "create") process.exit(1);
      const targetCommitish = args[args.indexOf("--target") + 1];
      const body = args[args.indexOf("--notes") + 1];
      const isPrerelease = args.includes("--prerelease");
      const identity = isPrerelease ? " tag-oid " + process.env.TAG_OID : "";
      if (isPrerelease && !args.includes("--latest=false")) process.exit(1);
      if (targetCommitish !== process.env.GITHUB_SHA || body !== `<!-- verified-set-sha256 ${process.env.VERIFIED_SET_SHA256}${identity} -->`) process.exit(1);
      state.release = { tagName: tag, isDraft: true, databaseId: 18, isPrerelease, targetCommitish, body, assets: [] };
      state.creates++;
      save();
      break;
    case "view":
      if (process.env.FAIL === "view") process.exit(1);
      console.log(JSON.stringify(state.release));
      if (process.env.FAIL === "replace-after-view") {
        state.release.databaseId++;
        save();
      }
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
      if (process.env.ADD_EXTRA_ON_UPLOAD === name) {
        state.release.assets.push({ name: "unverified.txt", state: "uploaded", digest });
      }
      save();
      if (process.env.MOVE_TAG_ON_UPLOAD === name) {
        execFileSync("git", ["--git-dir=origin.git", "update-ref", "refs/tags/" + tag, process.env.GITHUB_SHA]);
      }
      if (process.env.FAIL === "lost-response") process.exit(1);
      break;
    }
    default: process.exit(1);
  }
} else {
  process.exit(1);
}
