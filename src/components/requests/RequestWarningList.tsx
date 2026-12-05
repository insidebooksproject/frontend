import { Alert, AlertDescription } from '@/components/ui/alert';
import type { RequestValidationWarnings } from '@/types';

/** The warnings validating a Filled request gave, one alert each. */
export function RequestWarningList({ warnings }: { warnings: RequestValidationWarnings }) {
  const messages = [warnings.entry_age, warnings.release, warnings.postmarkdate].filter(Boolean);

  return (
    <div className="space-y-2">
      {messages.map((warning, index) => (
        <Alert key={index}>
          <AlertDescription>{warning}</AlertDescription>
        </Alert>
      ))}
    </div>
  );
}
