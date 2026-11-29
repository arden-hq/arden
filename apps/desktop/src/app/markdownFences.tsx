import { ANSWER_UI_FENCE } from "@arden-hq/answer-ui/fence";
import { configureMarkdownFences } from "@/components/ui/markdownFences";
import {
  InlineChart,
  InlineRows,
  InlineRowsPlaceholder,
  InlineSummary,
  LazyAnswerBlock
} from "@/features/chat";
import {
  INLINE_CHART_FENCE,
  INLINE_ROWS_FENCE,
  INLINE_SUMMARY_FENCE,
  parseInlineRows
} from "@/lib/navigation/appDestination";

configureMarkdownFences({
  [INLINE_ROWS_FENCE]: {
    streaming: "placeholder",
    render: (raw) => (parseInlineRows(raw) === null ? null : <InlineRows body={raw} />),
    placeholder: (raw) => <InlineRowsPlaceholder body={raw} />
  },
  [INLINE_SUMMARY_FENCE]: { streaming: "render", render: (raw) => <InlineSummary body={raw} /> },
  [INLINE_CHART_FENCE]: { streaming: "render", render: (raw) => <InlineChart body={raw} /> },
  [ANSWER_UI_FENCE]: {
    streaming: "block",
    render: (raw, closed) => <LazyAnswerBlock body={raw} closed={closed} />
  }
});
