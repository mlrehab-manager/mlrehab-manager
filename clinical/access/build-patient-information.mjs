import { readFile, writeFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
export async function buildPatientInformation(
  out,
  {
    local = false,
    profile,
    source: sourceInput,
    providerGuide: guideInput,
  } = {},
) {
  const raw = process.env.MLREHAB_PRIVACY_PROFILE;
  const p =
    profile ??
    (raw
      ? JSON.parse(raw)
      : local
        ? {
            name: "Profesional ficticio",
            registration: "FICT-123",
            address: "Dirección ficticia de pruebas",
            email: "consulta@example.invalid",
          }
        : null);
  if (
    !p ||
    ["name", "registration", "address", "email"].some(
      (k) => typeof p[k] !== "string" || !p[k].trim() || p[k].length > 500,
    ) ||
    !/^\S+@\S+\.\S+$/.test(p.email)
  )
    throw Error("Falta el perfil profesional de privacidad");
  const source =
    sourceInput ??
    (await readFile(
      new URL("./patient-information.txt", import.meta.url),
      "utf8",
    ));
  const text = source.replace(
    /\{\{(name|registration|address|email|date)\}\}/g,
    (_, k) => (k === "date" ? new Date().toISOString().slice(0, 10) : p[k]),
  );
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(
    await readFile(
      new URL("./consent-assets/NotoSans-Regular.ttf", import.meta.url),
    ),
    { subset: true },
  );
  doc.setTitle("Información de privacidad para pacientes");
  doc.setAuthor("");
  doc.setCreator("MLREHAB Manager");
  let page, y;
  const next = () => {
    page = doc.addPage([595.28, 841.89]);
    y = 790;
  };
  next();
  for (const paragraph of text.split(/\n\s*\n/)) {
    let line = "";
    for (const word of paragraph.trim().split(/\s+/)) {
      if (font.widthOfTextAtSize(line + (line ? " " : "") + word, 10.5) > 499) {
        if (y < 60) next();
        page.drawText(line, { x: 48, y, font, size: 10.5 });
        y -= 15;
        line = word;
      } else line += (line ? " " : "") + word;
    }
    if (line) {
      if (y < 60) next();
      page.drawText(line, { x: 48, y, font, size: 10.5 });
      y -= 15;
    }
    y -= 10;
  }
  await writeFile(new URL("patient-information.pdf", out), await doc.save());
  const providerGuide =
    guideInput ??
    (await readFile(new URL("./provider-review.txt", import.meta.url), "utf8"));
  await writeFile(
    new URL("provider-review.txt", out),
    providerGuide.replace(
      /\{\{(name|registration|address|email|date)\}\}/g,
      (_, k) => (k === "date" ? new Date().toISOString().slice(0, 10) : p[k]),
    ),
  );
}
