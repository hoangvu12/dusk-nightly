import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { CONTACTS_FILE, contactDetail, createVaultContacts } from "./vault-contacts.ts";

const fresh = () => {
  const dataDir = mkdtempSync(join(tmpdir(), "vault-contacts-"));
  return { dataDir, contacts: createVaultContacts({ dataDir }) };
};

it("answers one field of one contact, and keeps the file sealed on disk", () => {
  const { dataDir, contacts } = fresh();
  contacts.save("owner", { name: "Sally Kim", relation: "dentist", emails: ["sally@clinic.example"], phones: ["+351 912 345 678"], addresses: [] });
  expect(contacts.lookup("owner", "dentist", "phone")).toEqual({ ok: true, contact: expect.objectContaining({ name: "Sally Kim" }), field: "phone", values: ["+351 912 345 678"] });
  expect(contacts.lookup("owner", "Sally Kim", "address")).toMatchObject({ ok: false });
  expect(readFileSync(join(dataDir, CONTACTS_FILE)).includes("sally@clinic.example")).toBe(false);
  expect(createVaultContacts({ dataDir }).lookup("owner", "Sally", "email")).toMatchObject({ ok: true, values: ["sally@clinic.example"] });
});

it("keeps each owner's address book apart and asks which one when a name fits two", () => {
  const { contacts } = fresh();
  contacts.save("owner", { name: "Sam Lee", emails: ["sam@a.example"], phones: [], addresses: [] });
  contacts.save("owner", { name: "Sam Ortiz", emails: ["sam@b.example"], phones: [], addresses: [] });
  expect(contacts.lookup("someone-else", "Sam Lee", "email")).toMatchObject({ ok: false });
  expect(contacts.lookup("owner", "Sam", "email")).toMatchObject({ ok: false, candidates: [expect.objectContaining({ name: "Sam Lee" }), expect.objectContaining({ name: "Sam Ortiz" })] });
});

it("adds a bot's new detail to the contact it already has", () => {
  const { contacts } = fresh();
  contacts.save("owner", { name: "Mira Rao", emails: ["mira@a.example"], phones: [], addresses: [] }, "merge");
  contacts.save("owner", { name: "mira rao", emails: [], phones: ["+1 555 0100"], addresses: [] }, "merge");
  expect(contacts.list("owner")).toEqual([expect.objectContaining({ emails: ["mira@a.example"], phones: ["+1 555 0100"] })]);
});

it("recognises contact details in a sentence and leaves ordinary facts alone", () => {
  expect(contactDetail("Her email is mira@example.com")).toBe("email");
  expect(contactDetail("Call him on +44 20 7946 0958")).toBe("phone");
  expect(contactDetail("Mira Rao became publisher in 2024")).toBeNull();
});
