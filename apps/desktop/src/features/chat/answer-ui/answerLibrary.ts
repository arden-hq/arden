import { createElement, use } from "react";
import { createLibrary, type ComponentRenderer } from "@openuidev/react-lang";
import { keyedRenderNode } from "@/features/chat/answer-ui/elementKeys";
import {
  ANSWER_PARTS,
  ANSWER_UI_ROOT,
  COMPONENT_NAMES,
  type ComponentName,
  type PartProps
} from "@arden-hq/answer-ui";
import {
  ChecklistPart,
  ChildPart,
  ListPart,
  RowPart,
  SegmentedPart,
  SliderPart,
  StackPart,
  StepperPart,
  SwitchPart
} from "@/features/chat/answer-ui/controlParts";
import {
  BarChartPart,
  CalloutPart,
  HeaderPart,
  LineChartPart,
  MetricPart,
  StepPart,
  StepsPart,
  SummaryPart,
  TablePart,
  TilePart,
  TilesPart
} from "@/features/chat/answer-ui/figureParts";
import {
  ButtonPart,
  CopyPart,
  GalleryPart,
  OptionCardsPart,
  TabsPart,
  VisualCardsPart
} from "@/features/chat/answer-ui/cardParts";
import { FormulaPart, PlotPart } from "@/features/chat/answer-ui/formulaParts";
import { AnswerBlockReadyContext } from "@/features/chat/answer-ui/blockHost";
import { AppPart, ChartPart, DiagramPart } from "@/features/chat/answer-ui/frameParts";
import { ImagePart, RowsPart } from "@/features/chat/answer-ui/objectParts";

const RENDERERS = {
  Stack: StackPart,
  Header: HeaderPart,
  Option: ChildPart,
  Segmented: SegmentedPart,
  Slider: SliderPart,
  Switch: SwitchPart,
  Metric: MetricPart,
  Formula: FormulaPart,
  Summary: SummaryPart,
  BarChart: BarChartPart,
  Col: ChildPart,
  Table: TablePart,
  Callout: CalloutPart,
  Row: RowPart,
  List: ListPart,
  VisualCard: ChildPart,
  VisualCards: VisualCardsPart,
  OptionCard: ChildPart,
  OptionCards: OptionCardsPart,
  Tile: TilePart,
  Tiles: TilesPart,
  Step: StepPart,
  Steps: StepsPart,
  TabItem: ChildPart,
  Tabs: TabsPart,
  Photo: ChildPart,
  Gallery: GalleryPart,
  Stepper: StepperPart,
  CheckItem: ChildPart,
  Checklist: ChecklistPart,
  Copy: CopyPart,
  Series: ChildPart,
  LineChart: LineChartPart,
  Plot: PlotPart,
  Chart: ChartPart,
  Diagram: DiagramPart,
  App: AppPart,
  Rows: RowsPart,
  Image: ImagePart,
  Button: ButtonPart
} satisfies { readonly [K in ComponentName]: ComponentRenderer<PartProps<K>> };

export const answerLibrary = createLibrary({
  root: ANSWER_UI_ROOT,
  components: COMPONENT_NAMES.map((name) => ({
    ...ANSWER_PARTS[name],
    component: inBlock(RENDERERS[name])
  }))
});

/** What every part of a block is wrapped in, so no part handles it:
 *  - it draws nothing in its block's unpainted first render, when react-lang's
 *    store is still empty (`AnswerBlockReadyContext`);
 *  - the children it renders through `renderNode` are keyed by the statement
 *    they came from. react-lang keys a list by position, and a statement not
 *    drawn yet is left out of it, so a statement that lands out of order would
 *    shift the ones after it onto other keys: their state lost, their entry
 *    animation played again. */
function inBlock<R extends ComponentRenderer<never>>(Part: R): R {
  const part: ComponentRenderer<never> = Part;
  const InBlock: ComponentRenderer<never> = (props) =>
    use(AnswerBlockReadyContext)
      ? createElement(part, { ...props, renderNode: keyedRenderNode(props.renderNode) })
      : null;
  return InBlock as R;
}
