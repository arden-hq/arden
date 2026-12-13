import { useQuery } from "@tanstack/react-query";
import { listMail } from "@/api/mail";
import { onPermissionsChanged } from "@/api/permissions";
import { useSubscription } from "@/lib/react/useSubscription";
import type { MailCard } from "@arden-hq/protocol/sessions/mail";
import { queryClient } from "@/lib/data/queryClient";

const mailKey = (sessionId: string): readonly ["mail-drafts", string] =>
  ["mail-drafts", sessionId] as const;

export function refreshMail(sessionId: string | null): void {
  void queryClient.invalidateQueries({
    queryKey: sessionId === null ? ["mail-drafts"] : mailKey(sessionId)
  });
}

export function receiveMail(sessionId: string, card: MailCard): void {
  queryClient.setQueryData<{ drafts: readonly MailCard[] }>(mailKey(sessionId), (view) => {
    if (!view) return view;
    const current = view.drafts.find((draft) => draft.ref === card.ref);
    if (!current || current.revision > card.revision) return view;
    if (card.state === "sent" || card.state === "discarded")
      return { drafts: view.drafts.filter((draft) => draft.ref !== card.ref) };
    return { drafts: view.drafts.map((draft) => (draft.ref === card.ref ? card : draft)) };
  });
}

export function useMailDrafts(sessionId: string): readonly MailCard[] {
  const query = useQuery(
    {
      queryKey: mailKey(sessionId),
      queryFn: ({ signal }) => listMail(sessionId, signal),
      refetchOnWindowFocus: true
    },
    queryClient
  );
  useSubscription(() => onPermissionsChanged(() => refreshMail(sessionId)), [sessionId]);
  return query.data?.drafts ?? [];
}
