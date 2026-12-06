import { useId, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

interface FormFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'number' | 'password';
  placeholder?: string;
  hint?: string;
  error?: string;
  min?: number;
  max?: number;
}

export function FormField({
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  hint,
  error,
  min,
  max,
}: FormFieldProps) {
  const inputId = useId();
  const [showPassword, setShowPassword] = useState(false);

  const isPassword = type === 'password';
  const resolvedType = isPassword && showPassword ? 'text' : type;

  return (
    <div className="ui-field">
      <label className="ui-field-label" htmlFor={inputId}>
        {label}
      </label>
      <div className="ui-input-wrap">
        <input
          id={inputId}
          type={resolvedType}
          className={`ui-input ${isPassword ? 'ui-input-has-toggle' : ''}`.trim()}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          min={min}
          max={max}
        />
        {isPassword && (
          <button
            type="button"
            className="ui-input-toggle"
            onClick={() => setShowPassword((prev) => !prev)}
            aria-label={showPassword ? 'Hide value' : 'Show value'}
          >
            {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        )}
      </div>
      {error ? (
        <span className="ui-field-error">{error}</span>
      ) : hint ? (
        <span className="ui-field-hint">{hint}</span>
      ) : null}
    </div>
  );
}
