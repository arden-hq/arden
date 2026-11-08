import { useEffect, useState } from "react";

export function useLatestVersion(): string | undefined {
  const [version, setVersion] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/latest", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : undefined))
      .then((body: unknown) => {
        if (typeof body === "object" && body !== null && "version" in body && typeof body.version === "string") setVersion(body.version);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return version;
}
