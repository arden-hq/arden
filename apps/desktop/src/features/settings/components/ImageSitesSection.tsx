import { SettingsRows } from "@/components/layout/SettingsRows";
import { Button } from "@/components/ui/Button";
import { formatRelativePastAgo } from "@/lib/format/format";
import { useStore } from "@/stores";
import { Section } from "@/components/layout/Layout";
import { SettingsDataRow, SettingsEmpty } from "./SettingsPage";

export function ImageSitesSection(): React.JSX.Element {
  const sites = useStore((state) => state.prefs.imageSites);
  const setPref = useStore((state) => state.setPref);
  return (
    <Section label="Images that show by themselves" meta={`${sites.length}`}>
      {sites.length === 0 ? (
        <SettingsEmpty title="None yet" />
      ) : (
        <SettingsRows>
          {sites.toReversed().map((site) => (
            <SettingsDataRow
              key={site.host}
              columns="recipe"
              title={site.host}
              cell={
                <span className="settings-recipe-where">
                  {`Added ${formatRelativePastAgo(site.addedAt)}`}
                </span>
              }
              end={
                <Button
                  variant="quiet"
                  size="sm"
                  onClick={() =>
                    setPref(
                      "imageSites",
                      sites.filter((kept) => kept.host !== site.host)
                    )
                  }
                >
                  Remove
                </Button>
              }
            />
          ))}
        </SettingsRows>
      )}
    </Section>
  );
}
