import type { BrandingConfig } from '../types.ts';

export const DEFAULT_BRANDING_CONFIG: BrandingConfig = {
  portalName: 'JDM HRIS',
  primaryColor: '#162B49',
  accentColor: '#1D4E89',
  logoDataUrl: '',
  tagline: 'People, Payroll & Operations',
  emailHeaderText: 'People & HR Operations',
  emailFooterText:
    'This automated message was issued by your organization personnel portal. Please do not forward confidential links.',
  showLetterhead: true,
};

function darkenHex(hex: string, amount = 18): string {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : '162B49';
  const r = Math.max(0, parseInt(clean.slice(0, 2), 16) - amount);
  const g = Math.max(0, parseInt(clean.slice(2, 4), 16) - amount);
  const b = Math.max(0, parseInt(clean.slice(4, 6), 16) - amount);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export function resolveBranding(branding?: Partial<BrandingConfig> | null): BrandingConfig {
  const primaryColor =
    branding?.primaryColor && /^#[0-9a-fA-F]{6}$/.test(branding.primaryColor)
      ? branding.primaryColor
      : DEFAULT_BRANDING_CONFIG.primaryColor;
  const accentColor =
    branding?.accentColor && /^#[0-9a-fA-F]{6}$/.test(branding.accentColor)
      ? branding.accentColor
      : DEFAULT_BRANDING_CONFIG.accentColor;
  return {
    portalName: branding?.portalName?.trim() || DEFAULT_BRANDING_CONFIG.portalName,
    primaryColor,
    accentColor,
    logoDataUrl: branding?.logoDataUrl || '',
    tagline: branding?.tagline?.trim() || DEFAULT_BRANDING_CONFIG.tagline,
    emailHeaderText: branding?.emailHeaderText?.trim() || DEFAULT_BRANDING_CONFIG.emailHeaderText,
    emailFooterText: branding?.emailFooterText?.trim() || DEFAULT_BRANDING_CONFIG.emailFooterText,
    showLetterhead: branding?.showLetterhead ?? DEFAULT_BRANDING_CONFIG.showLetterhead,
  };
}

export function applyBrandingTheme(branding?: Partial<BrandingConfig> | null): BrandingConfig {
  const resolved = resolveBranding(branding);
  const root = document.documentElement;
  root.style.setProperty('--color-chrome', resolved.primaryColor);
  root.style.setProperty('--color-chrome-hover', darkenHex(resolved.primaryColor, 12));
  root.style.setProperty('--color-accent', resolved.accentColor);
  root.style.setProperty('--color-accent-hover', darkenHex(resolved.accentColor, 18));
  return resolved;
}

export function computeTenure(hireDate?: string | null): string {
  if (!hireDate) return '—';
  const start = new Date(`${hireDate.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(start.getTime())) return '—';
  const now = new Date();
  let months = (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth());
  if (now.getDate() < start.getDate()) months -= 1;
  if (months < 0) return 'Upcoming';
  if (months < 1) return '< 1 mo';
  const yrs = Math.floor(months / 12);
  const rem = months % 12;
  if (yrs === 0) return `${rem} mo${rem === 1 ? '' : 's'}`;
  if (rem === 0) return `${yrs} yr${yrs === 1 ? '' : 's'}`;
  return `${yrs} yr${yrs === 1 ? '' : 's'} ${rem} mo${rem === 1 ? '' : 's'}`;
}
