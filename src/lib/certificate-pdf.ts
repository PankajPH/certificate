import mongoose from "mongoose";
import { GridFSBucket, ObjectId } from "mongodb";
import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";

export type TemplateField = {
  key: string;
  label: string;
  type:
    | "participantName"
    | "workshopTitle"
    | "eventName"
    | "eventDates"
    | "venue"
    | "custom";
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontFamily: string;
  color: string;
  align: "left" | "center" | "right";
  fontWeight: "normal" | "bold";
};

export type CategoryField = {
  key: string;
  label: string;
  type: string;
};

export type ParticipantRecord = {
  _id: mongoose.Types.ObjectId;
  certificateId: string;
  participantName: string;
  email?: string;
  data?: Record<string, unknown>;
};

export type EventPdfInfo = {
  name: string;
  startDate: Date;
  endDate: Date;
  venue?: string;
  city?: string;
};

type CustomFontUrls = {
  regular: string;
  bold?: string;
};

const CUSTOM_FONT_URLS: Record<string, CustomFontUrls> = {
  "great vibes": {
    regular:
      "https://raw.githubusercontent.com/google/fonts/main/ofl/greatvibes/GreatVibes-Regular.ttf",
  },
  "alex brush": {
    regular:
      "https://raw.githubusercontent.com/google/fonts/main/ofl/alexbrush/AlexBrush-Regular.ttf",
  },
  allura: {
    regular:
      "https://raw.githubusercontent.com/google/fonts/main/ofl/allura/Allura-Regular.ttf",
  },
  "dancing script": {
    regular:
      "https://raw.githubusercontent.com/google/fonts/main/ofl/dancingscript/DancingScript%5Bwght%5D.ttf",
  },
  pacifico: {
    regular:
      "https://raw.githubusercontent.com/google/fonts/main/ofl/pacifico/Pacifico-Regular.ttf",
  },
  caveat: {
    regular:
      "https://raw.githubusercontent.com/google/fonts/main/ofl/caveat/Caveat%5Bwght%5D.ttf",
  },
  "playfair display": {
    regular:
      "https://raw.githubusercontent.com/google/fonts/main/ofl/playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf",
  },
  cinzel: {
    regular:
      "https://raw.githubusercontent.com/google/fonts/main/ofl/cinzel/Cinzel%5Bwght%5D.ttf",
  },
  montserrat: {
    regular:
      "https://raw.githubusercontent.com/google/fonts/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf",
  },
};

const fontBufferCache = new Map<string, Uint8Array>();

async function loadCustomFontBytes(url: string): Promise<Uint8Array> {
  const cached = fontBufferCache.get(url);
  if (cached) return cached;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch font (${response.status}): ${url}`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  fontBufferCache.set(url, bytes);
  return bytes;
}

export function getGridFSBucket(bucketName: string) {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error("MongoDB connection is not available.");
  }
  return new GridFSBucket(db, { bucketName });
}

function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    stream.on("data", (chunk: Buffer | Uint8Array | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

export async function readTemplateFromGridFS(fileId: ObjectId): Promise<Buffer> {
  const bucket = getGridFSBucket("certificateTemplates");
  const files = await bucket.find({ _id: fileId }).toArray();
  if (!files.length) {
    throw new Error("Certificate template file was not found.");
  }
  return streamToBuffer(bucket.openDownloadStream(fileId));
}

function parseColor(hex: string) {
  const clean = hex.replace("#", "");
  const red = parseInt(clean.slice(0, 2), 16) / 255;
  const green = parseInt(clean.slice(2, 4), 16) / 255;
  const blue = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(red, green, blue);
}

function formatEventDates(startDate: Date, endDate: Date) {
  const formatter = new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
  const start = formatter.format(new Date(startDate));
  const end = formatter.format(new Date(endDate));
  return start === end ? start : `${start} – ${end}`;
}

function getFieldText(
  field: TemplateField,
  participant: ParticipantRecord,
  event: EventPdfInfo,
  categoryFields: CategoryField[]
): string {
  const participantData = participant.data || {};

  switch (field.type) {
    case "participantName":
      return participant.participantName || "";

    case "eventName":
      return event.name || "";

    case "eventDates":
      return formatEventDates(event.startDate, event.endDate);

    case "venue":
      return [event.venue, event.city].filter(Boolean).join(", ");

    case "workshopTitle": {
      const directValue = participantData[field.key];
      if (directValue !== undefined && directValue !== null) {
        return String(directValue);
      }

      const candidates = [
        "workshop_title",
        "presentation_title",
        "title",
        "topic",
        "session_title",
      ];
      for (const key of candidates) {
        const value = participantData[key];
        if (value !== undefined && value !== null && String(value).trim()) {
          return String(value);
        }
      }

      const matchingField = categoryFields.find((item) => item.key === field.key);
      if (matchingField) {
        const value = participantData[matchingField.key];
        return value === undefined || value === null ? "" : String(value);
      }
      return "";
    }

    case "custom": {
      const value = participantData[field.key];
      return value === undefined || value === null ? "" : String(value);
    }

    default:
      return "";
  }
}

function wrapText(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number
): string[] {
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }

    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        line = candidate;
        continue;
      }

      if (line) {
        lines.push(line);
        line = "";
      }

      if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
        let part = "";
        for (const character of word) {
          const next = part + character;
          if (part && font.widthOfTextAtSize(next, fontSize) > maxWidth) {
            lines.push(part);
            part = character;
          } else {
            part = next;
          }
        }
        line = part;
      } else {
        line = word;
      }
    }

    if (line) lines.push(line);
  }

  return lines;
}

function getStandardFont(fontFamily: string, fontWeight: "normal" | "bold") {
  const family = fontFamily.toLowerCase();
  if (family.includes("courier")) {
    return fontWeight === "bold" ? StandardFonts.CourierBold : StandardFonts.Courier;
  }
  if (
    family.includes("times") ||
    family.includes("georgia") ||
    family.includes("playfair") ||
    family.includes("cinzel")
  ) {
    return fontWeight === "bold" ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman;
  }
  return fontWeight === "bold" ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
}

async function resolvePdfFont(
  outputDocument: PDFDocument,
  embeddedCache: Map<string, PDFFont>,
  fontFamily: string,
  fontWeight: "normal" | "bold"
): Promise<PDFFont> {
  const normalizedFamily = fontFamily.trim().toLowerCase();
  const cacheKey = `${normalizedFamily}:${fontWeight}`;
  const cached = embeddedCache.get(cacheKey);
  if (cached) return cached;

  const customEntry = CUSTOM_FONT_URLS[normalizedFamily];
  if (customEntry) {
    try {
      const fontUrl =
        fontWeight === "bold" && customEntry.bold
          ? customEntry.bold
          : customEntry.regular;
      const bytes = await loadCustomFontBytes(fontUrl);
      const embedded = await outputDocument.embedFont(bytes, { subset: true });
      embeddedCache.set(cacheKey, embedded);
      return embedded;
    } catch (fontError) {
      console.warn(
        `Falling back to standard font for "${fontFamily}":`,
        fontError
      );
    }
  }

  const fallback = await outputDocument.embedFont(
    getStandardFont(fontFamily, fontWeight)
  );
  embeddedCache.set(cacheKey, fallback);
  return fallback;
}

export async function createCertificatePDF(
  templateBuffer: Buffer,
  mimeType: string,
  fields: TemplateField[],
  participant: ParticipantRecord,
  event: EventPdfInfo,
  categoryFields: CategoryField[]
): Promise<Buffer> {
  const outputDocument = await PDFDocument.create();
  outputDocument.registerFontkit(fontkit);

  let page: PDFPage;
  let pageWidth: number;
  let pageHeight: number;

  if (mimeType === "application/pdf") {
    const sourceDocument = await PDFDocument.load(templateBuffer);
    const copiedPages = await outputDocument.copyPages(sourceDocument, [0]);
    page = copiedPages[0];
    outputDocument.addPage(page);
    pageWidth = page.getWidth();
    pageHeight = page.getHeight();
  } else if (mimeType === "image/png") {
    const image = await outputDocument.embedPng(templateBuffer);
    pageWidth = image.width;
    pageHeight = image.height;
    page = outputDocument.addPage([pageWidth, pageHeight]);
    page.drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight });
  } else if (mimeType === "image/jpeg") {
    const image = await outputDocument.embedJpg(templateBuffer);
    pageWidth = image.width;
    pageHeight = image.height;
    page = outputDocument.addPage([pageWidth, pageHeight]);
    page.drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight });
  } else {
    throw new Error("Unsupported certificate template file type.");
  }

  const embeddedFonts = new Map<string, PDFFont>();

  for (const field of fields) {
    const text = getFieldText(field, participant, event, categoryFields).trim();
    if (!text) continue;

    const font = await resolvePdfFont(
      outputDocument,
      embeddedFonts,
      field.fontFamily,
      field.fontWeight
    );

    const x = (field.x / 100) * pageWidth;
    const top = (field.y / 100) * pageHeight;
    const width = (field.width / 100) * pageWidth;
    const height = (field.height / 100) * pageHeight;

    const fontSize = Math.max(6, field.fontSize);
    const lineHeight = fontSize * 1.2;
    const lines = wrapText(text, font, fontSize, width);
    const maxLines = Math.max(1, Math.floor(height / lineHeight));
    const visibleLines = lines.slice(0, maxLines);
    const color = parseColor(field.color);

    visibleLines.forEach((line, index) => {
      const lineWidth = font.widthOfTextAtSize(line, fontSize);
      let drawX = x;

      if (field.align === "center") {
        drawX = x + Math.max(0, (width - lineWidth) / 2);
      } else if (field.align === "right") {
        drawX = x + Math.max(0, width - lineWidth);
      }

      const baselineY = pageHeight - top - fontSize - index * lineHeight;

      page.drawText(line, {
        x: drawX,
        y: baselineY,
        size: fontSize,
        font,
        color,
        maxWidth: width,
      });
    });
  }

  return Buffer.from(await outputDocument.save());
}
