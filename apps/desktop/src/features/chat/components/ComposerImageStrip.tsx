import { motion, useReducedMotionConfig } from "motion/react";
import { AttachedFileChip } from "@/features/chat/components/AttachedFileChip";
import type { UiMessageImage } from "@/stores";
import { type AttachedFile, ATTACHED_FILE_ENTRY } from "@/stores/composer-draft";
import { AttachedImageThumb } from "@/components/ui/AttachedImageThumb";
import { composerSectionMotion } from "@/features/chat/lib/composerMotion";

export function ComposerImageStrip({
  images,
  onRemove,
  files,
  onRemoveFile
}: {
  images: UiMessageImage[];
  onRemove: (index: number) => void;
  files: ReadonlyArray<AttachedFile>;
  onRemoveFile: (index: number) => void;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig();
  return (
    <motion.div
      key="pending-images"
      {...composerSectionMotion(reducedMotion)}
      className="board-composer__images"
    >
      {images.map((image, index) => (
        <AttachedImageThumb
          key={`${image.data.slice(0, 24)}-${index}`}
          src={`data:${image.mediaType};base64,${image.data}`}
          alt={`Attached image ${index + 1} of ${images.length}`}
          removeLabel={`Remove attached image ${index + 1} of ${images.length}`}
          onRemove={() => onRemove(index)}
        />
      ))}
      {files.map((file, index) => (
        <AttachedFileChip
          key={file.path}
          name={file.name}
          path={file.path}
          directory={file.entry === ATTACHED_FILE_ENTRY.directory}
          removable
          onClick={() => onRemoveFile(index)}
          aria-label={`Remove attached file ${file.name}`}
        />
      ))}
    </motion.div>
  );
}
