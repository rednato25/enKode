import type { Film, TestRowData } from "../../data/types";
import { isBitrateFilm, RATIO_HELP } from "../../lib/batch";
import { encodedRate } from "../../lib/filmSettings";
import { BFRAMES_TITLE, bframesAdvice } from "../../lib/film-mapping/progress";
import { describeTestSetting, filmTuneText, filmValueFor } from "../../lib/testSettings";
import { variantGainText, variantGainTitle } from "../../lib/variantGain";
import { Button } from "../Button";
import { Icon } from "../Icon";

interface TestsTableProps {
  film: Film;
  rows: TestRowData[];
  disabled: boolean;
  /** The CRF of film.json was chosen after these tests. */
  chosen: boolean;
  onUseCrf: (crf: number) => void;
  /** CRF or bitrate plus the settings of a variant. */
  onUseSettings: (row: TestRowData) => void;
}

function rowName(row: TestRowData): string {
  const variant = row.variant ? row.test.replace(/^(?:crf|abr)_[\d.]+_?/, "") : "";
  const rate = row.crf != null ? `CRF ${row.crf}` : row.bitrate != null ? `${row.bitrate} kb/s` : row.test;
  return variant ? `${rate}, ${variant}` : rate;
}

export function TestsTable({ film, rows, disabled, chosen, onUseCrf, onUseSettings }: TestsTableProps) {
  const bitrate = isBitrateFilm(film);
  const made = encodedRate(film)?.crf ?? null;
  const hasVariants = rows.some((row) => row.variant && row.settings?.length);
  return (
    <div className="tablecard">
      {hasVariants ? (
        <div className="testbase">
          <b>Film settings now</b>
          <span className="mono">{filmTuneText(film)}</span>
        </div>
      ) : null}
      <table aria-label={bitrate ? "Bitrate test results" : "CRF test results"} className="teststable">
        <thead>
          <tr>
            <th scope="col">Test</th>
            <th scope="col">kb/s</th>
            <th scope="col">QP I</th>
            <th scope="col">QP P</th>
            <th scope="col">QP B</th>
            <th scope="col" title={RATIO_HELP}>
              Ratio
            </th>
            <th scope="col">VMAF</th>
            <th scope="col" title="VMAF of the worst 5% of the frames.">
              5% low
            </th>
            <th scope="col" title={BFRAMES_TITLE}>
              B-frames
            </th>
            <th scope="col">
              <span className="sr-only">Use</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const saved = chosen && !row.variant && row.crf != null && row.crf === film.encodeCrf;
            const encoded = made !== null && !row.variant && row.crf === made;
            const usable = !row.stale && (row.variant ? Boolean(row.settings?.length) : row.crf != null && !bitrate);
            return (
              <tr key={row.id} className={row.mark ? "rec" : row.stale ? "stale" : undefined}>
                <td>
                  {rowName(row)}
                  {row.mark ? (
                    <span className="testmark">
                      {row.mark === "recommended" ? "starting point" : "nearest to the starting point"}
                    </span>
                  ) : null}
                  {row.settingsChanged?.length ? (
                    <span
                      className="testmark dim"
                      title={`Made with other settings than the film now: ${row.settingsChanged.join("; ")}. Rerun the tests to measure the current settings.`}
                    >
                      old settings
                    </span>
                  ) : row.stale ? (
                    <span className="testmark dim" title="Measured at another picture size or on other scenes than the newest tests.">
                      not comparable
                    </span>
                  ) : null}
                  {row.variant && row.settings?.length ? (
                    <span className="rowbadges">
                      {row.settings.map((setting) => {
                        const { label, code } = describeTestSetting(setting);
                        const now = filmValueFor(setting, film);
                        return (
                          <span className="rowbadge" key={setting} title={label}>
                            <b>{code}</b>
                            {now ? (now.same ? " same as film" : ` film ${now.value}`) : null}
                          </span>
                        );
                      })}
                    </span>
                  ) : null}
                  {row.gain ? (
                    <span className={`testgain ${row.gain.verdict}`} title={variantGainTitle(row.gain)}>
                      {variantGainText(row.gain)}
                    </span>
                  ) : row.gain === null ? (
                    <span
                      className="testgain"
                      title="Needs the film settings tested at two bitrates, one of them within 20% of this variant."
                    >
                      not compared: test the film settings near {row.kbps} kb/s
                    </span>
                  ) : null}
                </td>
                <td>{row.kbps}</td>
                <td>{row.qpI}</td>
                <td>{row.qpP}</td>
                <td>{row.qpB}</td>
                <td className="ratio">{row.ratio}</td>
                <td>{row.vmaf}</td>
                <td>{row.low5}</td>
                <td
                  className={`bframes${row.bframes && row.bframes.hit > 5 ? " hot" : ""}`}
                  title={row.bframes ? bframesAdvice(row.bframes) ?? BFRAMES_TITLE : "No x264 B-frames histogram in this test log."}
                >
                  {row.bframes ? `${row.bframes.hit.toFixed(1)}% at ${row.bframes.limit}` : "—"}
                </td>
                <td>
                  {encoded && (saved || !usable) ? (
                    <span className="testinuse">
                      <Icon name="check" size={13} strokeWidth={2.4} />
                      Encoded
                    </span>
                  ) : saved ? (
                    <span className={made === null ? "testinuse" : "testinuse is-waiting"}>
                      {made === null ? <Icon name="check" size={13} strokeWidth={2.4} /> : null}
                      {made === null ? "In use" : "Saved"}
                    </span>
                  ) : usable ? (
                    <Button
                      size="sm"
                      disabled={disabled}
                      title={
                        row.variant ? "Save this CRF or bitrate together with the settings of the variant." : undefined
                      }
                      aria-label={row.variant ? `Use the settings of ${rowName(row)}` : `Use ${rowName(row)}`}
                      onClick={() => (row.variant ? onUseSettings(row) : onUseCrf(row.crf!))}
                    >
                      {row.variant ? "Use settings" : "Use CRF"}
                    </Button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
