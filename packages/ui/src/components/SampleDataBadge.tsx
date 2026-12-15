import { sampleData } from "../lib/api";
import { Badge } from "./ui/badge";

/** Shown wherever the renderer runs on fixtures, so a sample effort is never taken for a real one. */
export function SampleDataBadge() {
  return sampleData ? (
    <Badge variant="warning" title="No bridge to Rex: this is fixture data, not your sessions">
      Sample data
    </Badge>
  ) : null;
}
