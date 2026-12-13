import React from 'react';
import type { FormFieldDef } from '../types.ts';
import { SignatureCapture, type SignaturePayload } from './SignatureCapture.tsx';

interface CustomFormRendererProps {
  fields: FormFieldDef[];
  answers: Record<string, unknown>;
  onAnswersChange: (next: Record<string, unknown>) => void;
  requiresSignature?: boolean;
  signatureStatement?: string;
  defaultSignerName?: string;
  onSignatureChange?: (sig: SignaturePayload) => void;
  readOnly?: boolean;
}

export function CustomFormRenderer({
  fields,
  answers,
  onAnswersChange,
  requiresSignature,
  signatureStatement,
  defaultSignerName,
  onSignatureChange,
  readOnly = false,
}: CustomFormRendererProps) {
  const setField = (key: string, val: unknown) => {
    onAnswersChange({ ...answers, [key]: val });
  };

  const toggleMultiselect = (key: string, option: string) => {
    const current = Array.isArray(answers[key]) ? (answers[key] as string[]) : [];
    const next = current.includes(option) ? current.filter((o) => o !== option) : [...current, option];
    setField(key, next);
  };

  return (
    <div className="space-y-3 text-xs">
      {fields.map((field) => {
        if (field.type === 'section_header') {
          return (
            <div key={field.id} className="pt-2 pb-1 border-b border-[#CBD5E1]">
              <div className="font-semibold text-[#162B49]">{field.label}</div>
              {field.helpText && <div className="text-[11px] text-[#4B5563] mt-0.5">{field.helpText}</div>}
            </div>
          );
        }

        const val = answers[field.key];

        return (
          <div key={field.id}>
            {field.type !== 'checkbox' && (
              <label className="block font-medium text-[#374151] mb-1">
                {field.label}
                {field.required && <span className="text-red-700 ml-0.5">*</span>}
              </label>
            )}

            {field.type === 'text' && (
              <input
                type="text"
                disabled={readOnly}
                required={field.required}
                placeholder={field.placeholder}
                value={String(val ?? '')}
                onChange={(e) => setField(field.key, e.target.value)}
                className="w-full h-8 px-2.5 border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89] disabled:bg-[#F6F8FA]"
              />
            )}

            {field.type === 'textarea' && (
              <textarea
                rows={3}
                disabled={readOnly}
                required={field.required}
                placeholder={field.placeholder}
                value={String(val ?? '')}
                onChange={(e) => setField(field.key, e.target.value)}
                className="w-full p-2 border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89] disabled:bg-[#F6F8FA]"
              />
            )}

            {field.type === 'number' && (
              <input
                type="number"
                disabled={readOnly}
                required={field.required}
                placeholder={field.placeholder}
                value={val === undefined || val === null ? '' : String(val)}
                onChange={(e) => setField(field.key, e.target.value)}
                className="w-full h-8 px-2.5 border border-[#CBD5E1] bg-white font-mono focus:outline-none focus:border-[#1D4E89] disabled:bg-[#F6F8FA]"
              />
            )}

            {field.type === 'date' && (
              <input
                type="date"
                disabled={readOnly}
                required={field.required}
                value={String(val ?? '')}
                onChange={(e) => setField(field.key, e.target.value)}
                className="w-full h-8 px-2.5 border border-[#CBD5E1] bg-white font-mono focus:outline-none focus:border-[#1D4E89] disabled:bg-[#F6F8FA]"
              />
            )}

            {field.type === 'select' && (
              <select
                disabled={readOnly}
                required={field.required}
                value={String(val ?? '')}
                onChange={(e) => setField(field.key, e.target.value)}
                className="w-full h-8 px-2 border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89] disabled:bg-[#F6F8FA]"
              >
                <option value="">Select an option...</option>
                {(field.options || []).map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            )}

            {field.type === 'radio' && (
              <div className="flex flex-wrap gap-4 pt-0.5">
                {(field.options || []).map((opt) => (
                  <label key={opt} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name={`fld_${field.id}`}
                      disabled={readOnly}
                      checked={val === opt}
                      onChange={() => setField(field.key, opt)}
                    />
                    <span>{opt}</span>
                  </label>
                ))}
              </div>
            )}

            {field.type === 'multiselect' && (
              <div className="flex flex-wrap gap-3 pt-0.5">
                {(field.options || []).map((opt) => {
                  const selected = Array.isArray(val) && val.includes(opt);
                  return (
                    <label key={opt} className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={readOnly}
                        checked={selected}
                        onChange={() => toggleMultiselect(field.key, opt)}
                      />
                      <span>{opt}</span>
                    </label>
                  );
                })}
              </div>
            )}

            {field.type === 'checkbox' && (
              <label className="inline-flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={Boolean(val)}
                  onChange={(e) => setField(field.key, e.target.checked)}
                  className="mt-0.5"
                />
                <span className="font-medium text-[#374151]">
                  {field.label}
                  {field.required && <span className="text-red-700 ml-0.5">*</span>}
                </span>
              </label>
            )}

            {field.helpText && <div className="text-[11px] text-[#4B5563] mt-0.5">{field.helpText}</div>}
          </div>
        );
      })}

      {!readOnly && requiresSignature && onSignatureChange && (
        <div className="pt-2">
          <SignatureCapture
            defaultName={defaultSignerName}
            statement={
              signatureStatement ||
              'I certify that the information submitted on this form is complete and accurate to the best of my knowledge.'
            }
            onChange={onSignatureChange}
          />
        </div>
      )}
    </div>
  );
}
