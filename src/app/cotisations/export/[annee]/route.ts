import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { connection } from "next/server";
import ExcelJS from "exceljs";
import { db, schema } from "@/db";
import { exigerUtilisateur } from "@/lib/auth";

/**
 * Export Excel des membres qui doivent encore payer leur cotisation pour l'année :
 * cotisations « à payer » (sans montant ni date), sauf si le membre a déjà payé une autre ligne de l'année.
 */
export async function GET(_req: Request, ctx: RouteContext<"/cotisations/export/[annee]">) {
  await connection();
  await exigerUtilisateur();
  const annee = Number((await ctx.params).annee);
  if (!Number.isInteger(annee)) return new Response("Année invalide", { status: 400 });

  const [an] = await db.select().from(schema.annees).where(eq(schema.annees.annee, annee));
  const aPayer = await db.select({ contactId: schema.cotisations.contactId, remarque: schema.cotisations.remarque })
    .from(schema.cotisations)
    .where(and(
      eq(schema.cotisations.annee, annee), isNull(schema.cotisations.montantCentimes), isNull(schema.cotisations.datePaiement),
      sql`not exists (select 1 from cotisations p where p.contact_id = ${schema.cotisations.contactId} and p.annee = ${annee} and p.montant_centimes > 0)`,
    ));
  const ids = [...new Set(aPayer.map((l) => l.contactId))];
  const contacts = ids.length
    ? await db.query.contacts.findMany({
        where: inArray(schema.contacts.id, ids),
        with: { formePolitesse: true, langues: { with: { langue: true } }, types: { with: { type: true } } },
      })
    : [];
  contacts.sort((a, b) => (a.nom ?? a.societe ?? "").localeCompare(b.nom ?? b.societe ?? "", "fr"));

  const classeur = new ExcelJS.Workbook();
  classeur.creator = "Farah Dogs";
  classeur.created = new Date();
  const f = classeur.addWorksheet(`Cotisations ${annee} à payer`, { views: [{ state: "frozen", ySplit: 1 }] });
  f.columns = [
    { header: "N° fiche", key: "id", width: 9 },
    { header: "Politesse", key: "politesse", width: 14 },
    { header: "Nom", key: "nom", width: 26 },
    { header: "Prénom", key: "prenom", width: 22 },
    { header: "Société", key: "societe", width: 24 },
    { header: "Adresse", key: "adresse", width: 30 },
    { header: "NPA", key: "npa", width: 8 },
    { header: "Localité", key: "localite", width: 20 },
    { header: "Canton", key: "canton", width: 9 },
    { header: "Pays", key: "pays", width: 8 },
    { header: "E-mail", key: "email", width: 30 },
    { header: "Téléphone mobile", key: "mobile", width: 17 },
    { header: "Téléphone", key: "tel", width: 17 },
    { header: "Langues", key: "langues", width: 18 },
    { header: "Type de membre", key: "types", width: 20 },
    { header: "Reçoit le mag", key: "mag", width: 13 },
    { header: "Montant dû (CHF)", key: "montant", width: 16, style: { numFmt: "#,##0.00" } },
    { header: "Remarque", key: "remarque", width: 30 },
  ];
  const remarques = new Map(aPayer.map((l) => [l.contactId, l.remarque]));
  const une = (s: string | null | undefined) => (s ?? "").replace(/\n/g, ", ");
  for (const c of contacts) {
    f.addRow({
      id: c.id, politesse: c.formePolitesse?.libelle ?? "", nom: une(c.nom), prenom: une(c.prenom), societe: une(c.societe),
      adresse: une(c.adresse), npa: c.codePostal ?? "", localite: c.localite ?? "", canton: c.canton ?? "", pays: c.pays ?? "",
      email: c.email ?? "", mobile: c.telMobile ?? "", tel: c.telPersonnel ?? c.telProfessionnel ?? "",
      langues: c.langues.map((l) => l.langue.libelle).join(", "), types: c.types.map((t) => t.type.libelle).join(", "),
      mag: c.magazine ? "oui" : "", montant: an?.cotisationDefautCentimes ? an.cotisationDefautCentimes / 100 : null,
      remarque: remarques.get(c.id) ?? "",
    });
  }
  const entete = f.getRow(1);
  entete.font = { bold: true, color: { argb: "FFFFFFFF" } };
  entete.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE40728" } };
  entete.alignment = { vertical: "middle" };
  entete.height = 20;
  f.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: f.columns.length } };
  if (contacts.length) {
    const total = f.addRow({ nom: `${contacts.length} membre(s)`, montant: an?.cotisationDefautCentimes ? (an.cotisationDefautCentimes / 100) * contacts.length : null });
    total.font = { bold: true };
  }

  const contenu = await classeur.xlsx.writeBuffer();
  return new Response(new Uint8Array(contenu as ArrayBuffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="cotisations-${annee}-a-payer.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
