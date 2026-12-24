/** What the final MKV holds, before a mux and after it. */
export function FinalContents({ rows }: { rows: { label: string; value: string }[] }) {
  return (
    <dl className="settingslist finalcontents">
      {rows.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
