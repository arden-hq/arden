import { AlertCircle } from "@/components/icons";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";

export function ListSkeleton(): React.JSX.Element {
  return (
    <SkeletonGroup className="flex flex-col gap-1.5 px-1 pt-1">
      {Array.from({ length: 7 }).map((_, i) => (
        <Skeleton
          key={i}
          height="1.75rem"
          width={`${72 - (i % 4) * 13}%`}
          className="rounded-card"
        />
      ))}
    </SkeletonGroup>
  );
}

export function ListError({
  title,
  message,
  onRetry
}: {
  title: string;
  message: string;
  onRetry?: () => void;
}): React.JSX.Element {
  return (
    <Callout
      tone="bad"
      icon={AlertCircle}
      title={title}
      action={
        onRetry && (
          <Button variant="danger" size="sm" onClick={onRetry}>
            Retry
          </Button>
        )
      }
    >
      {message}
    </Callout>
  );
}
