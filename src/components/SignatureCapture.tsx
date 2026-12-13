import React, { useCallback, useEffect, useRef, useState } from 'react';
import SignaturePad from 'signature_pad';
import { RotateCcw, Eraser, PenTool, Type, Upload } from 'lucide-react';

export interface SignaturePayload {
  signature_mode: 'draw' | 'type' | 'upload';
  signed_name: string;
  signature_data_url: string;
  consent_accepted: boolean;
}

interface SignatureCaptureProps {
  defaultName?: string;
  statement?: string;
  value?: Partial<SignaturePayload>;
  onChange: (payload: SignaturePayload) => void;
}

function renderTypedSignaturePng(name: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = 560;
  canvas.height = 140;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(24, 108);
  ctx.lineTo(536, 108);
  ctx.stroke();

  const text = name.trim();
  if (!text) return '';
  ctx.fillStyle = '#111827';
  ctx.font = 'italic 38px Georgia, "Times New Roman", serif';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, 28, 92, 504);
  return canvas.toDataURL('image/png');
}

export function SignatureCapture({
  defaultName = '',
  statement = 'I agree that my electronic signature is the legally binding equivalent of my handwritten signature on this record.',
  value,
  onChange,
}: SignatureCaptureProps) {
  const [mode, setMode] = useState<'draw' | 'type' | 'upload'>(value?.signature_mode || 'draw');
  const [signedName, setSignedName] = useState<string>(value?.signed_name ?? defaultName);
  const [consent, setConsent] = useState<boolean>(Boolean(value?.consent_accepted));
  const [dataUrl, setDataUrl] = useState<string>(value?.signature_data_url || '');
  const [uploadError, setUploadError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const padRef = useRef<SignaturePad | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const emitChange = useCallback(
    (nextMode: 'draw' | 'type' | 'upload', nextName: string, nextUrl: string, nextConsent: boolean) => {
      onChangeRef.current({
        signature_mode: nextMode,
        signed_name: nextName,
        signature_data_url: nextUrl,
        consent_accepted: nextConsent,
      });
    },
    [],
  );

  useEffect(() => {
    if (defaultName && !signedName) {
      setSignedName(defaultName);
    }
  }, [defaultName, signedName]);

  useEffect(() => {
    if (mode !== 'draw' || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ratio = Math.max(window.devicePixelRatio || 1, 1);
    const width = canvas.offsetWidth || 520;
    const height = 140;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.scale(ratio, ratio);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
    }

    const pad = new SignaturePad(canvas, {
      backgroundColor: '#FFFFFF',
      penColor: '#111827',
      minWidth: 0.9,
      maxWidth: 2.2,
    });
    padRef.current = pad;

    const handleEnd = () => {
      const nextUrl = pad.isEmpty() ? '' : pad.toDataURL('image/png');
      setDataUrl(nextUrl);
      emitChange('draw', signedName, nextUrl, consent);
    };
    pad.addEventListener('endStroke', handleEnd);

    return () => {
      pad.removeEventListener('endStroke', handleEnd);
      pad.off();
      padRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    if (mode === 'type') {
      const nextUrl = signedName.trim() ? renderTypedSignaturePng(signedName) : '';
      setDataUrl(nextUrl);
      emitChange('type', signedName, nextUrl, consent);
    }
  }, [mode, signedName, consent, emitChange]);

  const handleClearDraw = () => {
    if (padRef.current) {
      padRef.current.clear();
    }
    setDataUrl('');
    emitChange('draw', signedName, '', consent);
  };

  const handleUndoDraw = () => {
    const pad = padRef.current;
    if (!pad) return;
    const strokes = pad.toData();
    if (strokes.length > 0) {
      strokes.pop();
      pad.fromData(strokes);
      const nextUrl = pad.isEmpty() ? '' : pad.toDataURL('image/png');
      setDataUrl(nextUrl);
      emitChange('draw', signedName, nextUrl, consent);
    }
  };

  const handleUploadImage = (file: File | null) => {
    setUploadError(null);
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setUploadError('Please upload a PNG or JPEG signature image.');
      return;
    }
    if (file.size > 450 * 1024) {
      setUploadError('Signature image must be under 450 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      setDataUrl(result);
      emitChange('upload', signedName, result, consent);
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="border border-[#CBD5E1] bg-[#F6F8FA] p-3 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-[#111827]">Electronic Signature</span>
        <div className="flex border border-[#CBD5E1] bg-white">
          <button
            type="button"
            onClick={() => {
              setMode('draw');
              setDataUrl('');
              emitChange('draw', signedName, '', consent);
            }}
            className={`px-2.5 py-1 flex items-center gap-1 font-medium whitespace-nowrap ${
              mode === 'draw' ? 'bg-[#162B49] text-white' : 'text-[#374151] hover:bg-[#F6F8FA]'
            }`}
          >
            <PenTool className="w-3 h-3" />
            <span>Draw</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('type')}
            className={`px-2.5 py-1 flex items-center gap-1 font-medium border-l border-[#CBD5E1] whitespace-nowrap ${
              mode === 'type' ? 'bg-[#162B49] text-white' : 'text-[#374151] hover:bg-[#F6F8FA]'
            }`}
          >
            <Type className="w-3 h-3" />
            <span>Type</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('upload');
              setDataUrl('');
              emitChange('upload', signedName, '', consent);
            }}
            className={`px-2.5 py-1 flex items-center gap-1 font-medium border-l border-[#CBD5E1] whitespace-nowrap ${
              mode === 'upload' ? 'bg-[#162B49] text-white' : 'text-[#374151] hover:bg-[#F6F8FA]'
            }`}
          >
            <Upload className="w-3 h-3" />
            <span>Upload</span>
          </button>
        </div>
      </div>

      <div>
        <label className="block font-medium text-[#374151] mb-1">Printed Legal Full Name *</label>
        <input
          type="text"
          value={signedName}
          onChange={(e) => {
            const val = e.target.value;
            setSignedName(val);
            emitChange(mode, val, mode === 'type' ? renderTypedSignaturePng(val) : dataUrl, consent);
          }}
          placeholder="Enter your full legal name"
          className="w-full h-8 px-2.5 border border-[#CBD5E1] bg-white focus:outline-none focus:border-[#1D4E89]"
        />
      </div>

      {mode === 'draw' && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-[#4B5563]">
            <span>Sign inside the box below</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleUndoDraw}
                className="px-2 py-0.5 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                onClick={handleClearDraw}
                className="px-2 py-0.5 border border-[#CBD5E1] bg-white hover:bg-[#EDF1F5] flex items-center gap-1"
              >
                <Eraser className="w-3 h-3" />
                <span>Clear</span>
              </button>
            </div>
          </div>
          <div className="border border-[#CBD5E1] bg-white">
            <canvas ref={canvasRef} className="w-full h-[140px] block cursor-crosshair touch-none" />
          </div>
        </div>
      )}

      {mode === 'type' && (
        <div className="space-y-1">
          <div className="text-[11px] text-[#4B5563]">Generated Signature Preview</div>
          <div className="border border-[#CBD5E1] bg-white p-2 min-h-[96px] flex items-center justify-center">
            {dataUrl ? (
              <img src={dataUrl} alt="Typed signature preview" className="max-h-24 object-contain" />
            ) : (
              <span className="text-[#4B5563]">Enter your printed legal name above to generate signature</span>
            )}
          </div>
        </div>
      )}

      {mode === 'upload' && (
        <div className="space-y-2">
          <input
            type="file"
            accept="image/png,image/jpeg"
            onChange={(e) => handleUploadImage(e.target.files?.[0] || null)}
            className="w-full text-[11px] file:mr-2 file:py-1 file:px-2 file:border file:border-[#CBD5E1] file:bg-white file:text-xs"
          />
          {uploadError && <div className="text-red-700">{uploadError}</div>}
          {dataUrl && (
            <div className="border border-[#CBD5E1] bg-white p-2 flex justify-center">
              <img src={dataUrl} alt="Uploaded signature" className="max-h-24 object-contain" />
            </div>
          )}
        </div>
      )}

      <label className="flex items-start gap-2 pt-1 text-[11px] text-[#374151] cursor-pointer">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => {
            const next = e.target.checked;
            setConsent(next);
            emitChange(mode, signedName, dataUrl, next);
          }}
          className="mt-0.5 shrink-0"
        />
        <span>{statement}</span>
      </label>
    </div>
  );
}
