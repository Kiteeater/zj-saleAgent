import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { type PersonProfileRow, peopleProfiles } from "../../db/schema.js";

export function resolveCanonicalPersonIdentity(rawName: string): {
  id: string;
  slug: string;
  name: string;
  aliases: string[];
} {
  const base = rawName.replace(/[（(][^）)]*[）)]/g, "").trim();
  if (/^(邱|邱主任|老邱|我邱)$/.test(base) || base.includes("邱主任")) {
    return {
      id: "person-qiu-zhuren",
      slug: "qiu-zhuren",
      name: "邱主任",
      aliases: ["邱主任", "老邱", "我邱", "发言人A"],
    };
  }
  if (/^(吕|吕师傅|老吕)$/.test(base) || base.includes("吕师傅") || base.includes("老吕")) {
    return {
      id: "person-lv-shifu",
      slug: "lv-shifu",
      name: "吕师傅",
      aliases: ["吕师傅", "老吕", "发言人C"],
    };
  }
  if (/^(贺|贺旭|贺工|贺总|老贺)$/.test(base) || base.includes("贺旭") || base.includes("贺工")) {
    return {
      id: "person-he-xu",
      slug: "he-xu",
      name: "贺旭",
      aliases: ["贺旭", "贺工", "贺总", "老贺", "发言人D"],
    };
  }
  if (/^(林可|小林|林工)$/.test(base) || base.includes("林可")) {
    return {
      id: "person-lin-ke",
      slug: "lin-ke",
      name: "林可",
      aliases: ["林可", "小林", "林工", "发言人B"],
    };
  }
  if (base.includes("小方")) {
    return {
      id: "person-xiao-fang",
      slug: "xiao-fang",
      name: "小方",
      aliases: ["小方"],
    };
  }
  if (base.includes("袁工")) {
    return {
      id: "person-yuan-gong",
      slug: "yuan-gong",
      name: "袁工",
      aliases: ["袁工"],
    };
  }
  if (base.includes("许嘉禾") || base.includes("许工")) {
    return {
      id: "person-xu-jiahe",
      slug: "xu-jiahe",
      name: "许嘉禾",
      aliases: ["许嘉禾", "许工"],
    };
  }
  if (base.includes("周老师")) {
    return {
      id: "person-zhou-laoshi",
      slug: "zhou-laoshi",
      name: "周老师",
      aliases: ["周老师"],
    };
  }
  if (base.includes("小唐") || base.includes("唐同学")) {
    return {
      id: "person-xiao-tang",
      slug: "xiao-tang",
      name: "小唐",
      aliases: ["小唐", "唐同学"],
    };
  }

  const ascii = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const slug =
    ascii.length >= 2
      ? ascii
      : `p-${crypto.createHash("sha1").update(base).digest("hex").slice(0, 8)}`;
  return {
    id: `person-${slug}`,
    slug,
    name: base || rawName.trim(),
    aliases: [rawName.trim()],
  };
}

export function findPersonRow(personIdOrSlug: string): PersonProfileRow | undefined {
  const byId = db.select().from(peopleProfiles).where(eq(peopleProfiles.id, personIdOrSlug)).get();
  if (byId) return byId;
  const bySlug = db
    .select()
    .from(peopleProfiles)
    .where(eq(peopleProfiles.slug, personIdOrSlug))
    .get();
  if (bySlug) return bySlug;
  const canonical = resolveCanonicalPersonIdentity(personIdOrSlug);
  return db.select().from(peopleProfiles).where(eq(peopleProfiles.id, canonical.id)).get();
}
