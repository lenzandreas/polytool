/** What people who open the file with the password may not do. Programs are free to ignore this. */
export interface Limits {
  print?: boolean;
  copy?: boolean;
  change?: boolean;
}

/** Longer passwords would be cut off by the PDF format. */
export const MAX_PASSWORD_BYTES = 127;

/** The PDF format asks for this form, so that the same password typed on another device is the same. */
export const normalPassword = (password: string): string => password.normalize('NFKC');
export const passwordTooLong = (password: string): boolean => new TextEncoder().encode(normalPassword(password)).length > MAX_PASSWORD_BYTES;

/**
 * The bytes a known password may stand for. Files encrypted in older ways use
 * one byte per letter, newer ones UTF-8, which differs for letters such as "ü".
 */
export function passwordForms(password: string): Uint8Array[] {
  const forms = [new TextEncoder().encode(password), new TextEncoder().encode(normalPassword(password))];
  if ([...password].every((c) => c.codePointAt(0)! < 256)) forms.push(Uint8Array.from(password, (c) => c.charCodeAt(0)));
  return forms.filter((f, i) => forms.findIndex((g) => g.join() === f.join()) === i);
}

/** Tells qpdf to take the current password from this file, byte by byte. */
export const PASSWORD_FILE = '/password';
export const passwordArgs = [`--password-file=${PASSWORD_FILE}`, '--password-mode=bytes'];

export function encryptArgs(password: string, limits: Limits): string[] {
  const user = normalPassword(password);
  // Whoever knows the owner password may do everything. With limits, nobody knows it.
  const limited = limits.print || limits.copy || limits.change;
  const owner = limited ? [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('') : user;
  return [
    '--encrypt',
    `--user-password=${user}`,
    `--owner-password=${owner}`,
    '--bits=256',
    ...(limits.print ? ['--print=none'] : []),
    ...(limits.copy ? ['--extract=n'] : []),
    ...(limits.change ? ['--modify=none'] : []),
    '--',
  ];
}

export const decryptArgs = ['--decrypt'];
