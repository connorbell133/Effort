// The release a packaged build reports. A candidate build sets its version only in the package
// (electron-builder extraMetadata), so the candidate tag wins over package.json, matching
// verify-macos-dmg.sh.
export function desktopRelease(packageVersion, releaseTag = "") {
  const candidate = /^v(\d+\.\d+\.\d+-rc\.\d+)$/.exec(releaseTag);
  return candidate ? candidate[1] : packageVersion;
}
