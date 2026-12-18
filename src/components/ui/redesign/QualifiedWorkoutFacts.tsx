import type { selectQualifiedWorkoutDetailPresentation } from "@/utils/reporting/qualifiedWorkoutDetail";
import { ReportingSection } from "./ReportingPrimitives";
import styles from "./reporting.module.css";

export function QualifiedWorkoutFacts({ presentation }: {
  presentation: ReturnType<typeof selectQualifiedWorkoutDetailPresentation>;
}) {
  if (!presentation) return null;

  return (
    <ReportingSection title={`${presentation.source} recorded facts`}>
      <dl className={styles.facts}>
        {presentation.facts.map((fact) => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.dateTime ? <time dateTime={fact.dateTime}>{fact.value}</time> : fact.value}</dd>
          </div>
        ))}
      </dl>
    </ReportingSection>
  );
}
