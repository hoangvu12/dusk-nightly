/** One person or place in the Vault's address book. Lists hold each kind of detail in the order the person saved them. */
export interface VaultContact {
  id: string;
  name: string;
  /** How they relate to the owner, like "sister" or "dentist"; never a contact detail. */
  relation: string;
  emails: string[];
  phones: string[];
  addresses: string[];
  updatedAt: number;
}

export const CONTACT_FIELDS = ["email", "phone", "address"] as const;
export type ContactField = typeof CONTACT_FIELDS[number];

export const CONTACT_NAME_MAX = 120;
export const CONTACT_VALUE_MAX = 500;
export const CONTACT_VALUES_MAX = 10;

export type ContactInput = Partial<Pick<VaultContact, "name" | "relation" | "emails" | "phones" | "addresses">>;
