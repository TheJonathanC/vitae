import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/tauri";
import {
  Library,
  LibraryKind,
  LibraryRow,
  PersonalVariation,
  PersonStore,
  Profile,
  ProfileRow,
  ProfileSpec,
  ResumeData,
  ResumePersonalInfo,
} from "../types";
import {
  emptyLibrary,
  itemKey,
  newEntriesFromResume,
  parseLibrary,
  parsePersonStore,
  parseProfile,
  planResumeSave,
  serializeItem,
  serializePersonStore,
  serializeProfile,
} from "../utils/library";
import { createId } from "../utils/templateEngine";

export type PersonalSaveAction =
  | { kind: "skip" }
  | { kind: "update_base" }
  | { kind: "update_variation"; id: string }
  | { kind: "new_variation"; label: string };

export type EntriesSaveMode = "none" | "add_new" | "add_and_update";

export type ProfileSaveAction =
  | { kind: "none" }
  | { kind: "update"; id: string }
  | { kind: "new"; name: string };

export interface SaveFromResumeOptions {
  data: ResumeData;
  personalAction: PersonalSaveAction;
  entriesMode: EntriesSaveMode;
  profileAction: ProfileSaveAction;
}

export interface SaveFromResumeResult {
  personalSaved: string | null;
  createdCount: number;
  updatedCount: number;
  profileName: string | null;
}

/** The user's saved personal info & variations, library of entries and profiles, with save helpers. */
export function useDetails() {
  const [personStore, setPersonStore] = useState<PersonStore>(() => parsePersonStore(null));
  const [library, setLibrary] = useState<Library>(emptyLibrary);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [personJson, rows, profileRows] = await Promise.all([
        invoke<string | null>("get_person"),
        invoke<LibraryRow[]>("list_library_items"),
        invoke<ProfileRow[]>("list_profiles"),
      ]);
      setPersonStore(parsePersonStore(personJson));
      setLibrary(parseLibrary(Array.isArray(rows) ? rows : []));
      setProfiles(Array.isArray(profileRows) ? profileRows.map(parseProfile) : []);
      setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const savePersonStore = useCallback(
    async (base: ResumePersonalInfo, variations: PersonalVariation[]) => {
      await invoke("save_person", { data: serializePersonStore(base, variations) });
      setPersonStore({ base, variations });
    },
    []
  );

  const savePerson = useCallback(
    async (next: ResumePersonalInfo) => {
      await savePersonStore(next, personStore.variations);
    },
    [personStore.variations, savePersonStore]
  );

  const savePersonalVariation = useCallback(
    async (variation: Omit<PersonalVariation, "id"> & { id?: string }) => {
      const id = variation.id || createId("pv");
      const entry: PersonalVariation = { ...variation, id };
      const exists = personStore.variations.some((v) => v.id === id);
      const next = exists
        ? personStore.variations.map((v) => (v.id === id ? entry : v))
        : [...personStore.variations, entry];
      await savePersonStore(personStore.base, next);
      return entry;
    },
    [personStore, savePersonStore]
  );

  const deletePersonalVariation = useCallback(
    async (id: string) => {
      const next = personStore.variations.filter((v) => v.id !== id);
      await savePersonStore(personStore.base, next);
    },
    [personStore, savePersonStore]
  );

  /** Pass `id` null to add a new entry. */
  const saveItem = useCallback(
    async (kind: LibraryKind, id: string | null, fields: Record<string, unknown>) => {
      const saved = await invoke<LibraryRow | undefined>("save_library_item", {
        id,
        kind,
        data: JSON.stringify(fields),
      });
      await load();
      return saved;
    },
    [load]
  );

  const deleteItem = useCallback(
    async (id: string) => {
      await invoke("delete_library_item", { id });
      await load();
    },
    [load]
  );

  const saveProfile = useCallback(
    async (id: string | null, name: string, spec: ProfileSpec) => {
      await invoke("save_profile", { id, name, data: serializeProfile(spec) });
      await load();
    },
    [load]
  );

  const deleteProfile = useCallback(
    async (id: string) => {
      await invoke("delete_profile", { id });
      await load();
    },
    [load]
  );

  /** Adds what's in a resume to the library and fills in personal info if none is saved yet. */
  const importFromResume = useCallback(
    async (data: ResumeData): Promise<number> => {
      const entries = newEntriesFromResume(data, library);
      for (const { kind, item } of entries) {
        await invoke("save_library_item", { id: null, kind, data: serializeItem(item) });
      }
      if (!personStore.base.name && data.personal.name) {
        await invoke("save_person", {
          data: serializePersonStore({ ...data.personal }, personStore.variations),
        });
      }
      await load();
      return entries.length;
    },
    [library, personStore, load]
  );

  /**
   * Saves details from an active resume form into My details:
   * - Optionally updates base personal info or saves/updates a personal variation
   * - Optionally adds new entries and/or updates matching library items
   * - Optionally creates or updates a profile referencing those items
   */
  const saveFromResume = useCallback(
    async ({
      data,
      personalAction,
      entriesMode,
      profileAction,
    }: SaveFromResumeOptions): Promise<SaveFromResumeResult> => {
      let personalSaved: string | null = null;
      let chosenVariationId: string | undefined;

      if (personalAction.kind === "update_base") {
        await savePersonStore({ ...data.personal }, personStore.variations);
        personalSaved = "base personal details";
      } else if (personalAction.kind === "update_variation") {
        const existing = personStore.variations.find((v) => v.id === personalAction.id);
        if (existing) {
          const updated: PersonalVariation = {
            ...existing,
            name: data.personal.name,
            title: data.personal.title,
            email: data.personal.email,
            phone: data.personal.phone,
            location: data.personal.location,
            website: data.personal.website,
            linkedin: data.personal.linkedin,
            github: data.personal.github,
            summary: data.personal.summary,
          };
          await savePersonStore(
            personStore.base,
            personStore.variations.map((v) => (v.id === existing.id ? updated : v))
          );
          chosenVariationId = existing.id;
          personalSaved = `variation "${existing.label}"`;
        }
      } else if (personalAction.kind === "new_variation") {
        const label = personalAction.label.trim();
        if (label) {
          const created = await savePersonalVariation({
            label,
            name: data.personal.name,
            title: data.personal.title,
            email: data.personal.email,
            phone: data.personal.phone,
            location: data.personal.location,
            website: data.personal.website,
            linkedin: data.personal.linkedin,
            github: data.personal.github,
            summary: data.personal.summary,
          });
          chosenVariationId = created.id;
          personalSaved = `variation "${label}"`;
        }
      }

      const plan = planResumeSave(data, library);
      let createdCount = 0;
      let updatedCount = 0;

      // Track id map so a newly saved profile can reference both matched & newly created library items.
      const savedIdsByKey = new Map<string, string>();
      (Object.keys(library) as LibraryKind[]).forEach((kind) => {
        library[kind].forEach((item) => {
          savedIdsByKey.set(`${kind}:${itemKey(kind, item)}`, item.id);
        });
      });

      if (entriesMode === "add_new" || entriesMode === "add_and_update") {
        for (const { kind, item } of plan.toCreate) {
          const row = await invoke<LibraryRow | undefined>("save_library_item", {
            id: null,
            kind,
            data: serializeItem(item),
          });
          if (row?.id) savedIdsByKey.set(`${kind}:${itemKey(kind, item)}`, row.id);
          createdCount++;
        }
      }

      if (entriesMode === "add_and_update") {
        for (const { id, kind, item } of plan.toUpdate) {
          await invoke("save_library_item", {
            id,
            kind,
            data: serializeItem(item),
          });
          savedIdsByKey.set(`${kind}:${itemKey(kind, item)}`, id);
          updatedCount++;
        }
      }

      let profileName: string | null = null;
      if (profileAction.kind !== "none") {
        const pickIds = <T extends object>(kind: LibraryKind, list: T[], toItem: (x: T) => unknown) => {
          const ids: string[] = [];
          for (const entry of list) {
            const key = `${kind}:${itemKey(kind, toItem(entry) as never)}`;
            const id = savedIdsByKey.get(key);
            if (id && !ids.includes(id)) ids.push(id);
          }
          return ids;
        };

        const certCandidates = plan.toCreate
          .concat(plan.toUpdate.map((u) => ({ kind: u.kind, item: u.item })))
          .filter((e) => e.kind === "certification")
          .map((e) => savedIdsByKey.get(`certification:${itemKey("certification", e.item)}`))
          .filter((id): id is string => !!id);

        const customCandidates = plan.toCreate
          .concat(plan.toUpdate.map((u) => ({ kind: u.kind, item: u.item })))
          .filter((e) => e.kind === "custom")
          .map((e) => savedIdsByKey.get(`custom:${itemKey("custom", e.item)}`))
          .filter((id): id is string => !!id);

        const existingProfile =
          profileAction.kind === "update"
            ? profiles.find((p) => p.id === profileAction.id)
            : undefined;

        const nextSpec: ProfileSpec = {
          personalVariationId: chosenVariationId ?? existingProfile?.personalVariationId,
          headline: data.personal.title || "",
          summary: data.personal.summary || "",
          experienceIds: pickIds("experience", data.experience, (x) => x),
          projectIds: pickIds("project", data.projects, (x) => x),
          educationIds: pickIds("education", data.education, (x) => x),
          skillIds: pickIds("skill", data.skills, (x) => x),
          certificationIds: Array.from(new Set(certCandidates)),
          customIds: Array.from(new Set(customCandidates)),
        };

        const targetId = existingProfile ? existingProfile.id : null;
        const targetName = existingProfile ? existingProfile.name : profileAction.kind === "new" ? profileAction.name.trim() : "";
        if (targetName) {
          await invoke("save_profile", {
            id: targetId,
            name: targetName,
            data: serializeProfile(nextSpec),
          });
          profileName = targetName;
        }
      }

      await load();
      return { personalSaved, createdCount, updatedCount, profileName };
    },
    [library, personStore, profiles, savePersonStore, savePersonalVariation, load]
  );

  return {
    person: personStore.base,
    personStore,
    library,
    profiles,
    loading,
    error,
    reload: load,
    savePerson,
    savePersonStore,
    savePersonalVariation,
    deletePersonalVariation,
    saveItem,
    deleteItem,
    saveProfile,
    deleteProfile,
    importFromResume,
    saveFromResume,
  };
}
