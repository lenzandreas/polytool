type PasswordAsker = (name: string, wrong: boolean) => Promise<string | null>;

let asker: PasswordAsker = async () => null;

/** Lets the app provide the dialog that asks for the password of a protected file. */
export const setPasswordAsker = (fn: PasswordAsker): void => void (asker = fn);

/** Resolves to null if the user cancels. */
export const askPassword: PasswordAsker = (name, wrong) => asker(name, wrong);
