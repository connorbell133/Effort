import { Alert, AlertAction, AlertDescription, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";

/** A load that failed, where its "Loading…" would be: what went wrong, and Retry. */
export function LoadError({ title, error, retry, className }: { title: string; error: string; retry: () => void; className?: string }) {
  return (
    <Alert variant="error" size="compact" className={className}>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="break-words">{error}</AlertDescription>
      <AlertAction>
        <Button size="compact" variant="outline" onClick={retry}>
          Retry
        </Button>
      </AlertAction>
    </Alert>
  );
}
