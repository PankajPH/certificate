import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { GridFSBucket } from "mongodb";
import { z } from "zod";

import { getAuthenticatedAdmin } from "@/lib/admin-auth";
import { connectDB } from "@/lib/mongodb";
import CertificateTemplate from "@/models/CertificateTemplate";

const MAX_FILE_SIZE = 20 * 1024 * 1024;

const ALLOWED_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
];

const nameSchema = z.string().trim().min(2).max(150);

const fieldSchema = z.object({
  key: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(150),
  type: z.enum([
    "participantName",
    "workshopTitle",
    "eventName",
    "eventDates",
    "venue",
    "custom",
  ]),
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  width: z.number().min(1).max(100),
  height: z.number().min(1).max(100),
  fontSize: z.number().min(6).max(200),
  fontFamily: z.string().trim().min(1).max(100),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  align: z.enum(["left", "center", "right"]),
  fontWeight: z.enum(["normal", "bold"]),
});

const updateSchema = z.object({
  fields: z.array(fieldSchema).max(30),
  status: z.enum(["draft", "published"]).optional(),
});

type RouteContext = {
  params: Promise<{ templateId: string }>;
};

async function getBucket() {
  await connectDB();

  const db = mongoose.connection.db;

  if (!db) {
    throw new Error("MongoDB connection is not available.");
  }

  return new GridFSBucket(db, {
    bucketName: "certificateTemplates",
  });
}

function uploadBuffer(
  bucket: GridFSBucket,
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<mongoose.Types.ObjectId> {
  return new Promise((resolve, reject) => {
    const uploadStream = bucket.openUploadStream(fileName, {
      metadata: {
        contentType: mimeType,
        uploadedAt: new Date(),
      },
    });

    uploadStream.on("error", reject);

    uploadStream.on("finish", () => {
      resolve(uploadStream.id as mongoose.Types.ObjectId);
    });

    uploadStream.end(buffer);
  });
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const admin = await getAuthenticatedAdmin();

    if (!admin) {
      return NextResponse.json(
        { success: false, message: "Unauthorized." },
        { status: 401 }
      );
    }

    const { templateId } = await context.params;

    if (!mongoose.isValidObjectId(templateId)) {
      return NextResponse.json(
        { success: false, message: "Invalid template ID." },
        { status: 400 }
      );
    }

    const body: unknown = await request.json();
    const validation = updateSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        {
          success: false,
          message: "Invalid template settings.",
          errors: validation.error.flatten(),
        },
        { status: 400 }
      );
    }

    const keys = validation.data.fields.map((field) => field.key);

    if (new Set(keys).size !== keys.length) {
      return NextResponse.json(
        {
          success: false,
          message: "Each certificate field must have a unique key.",
        },
        { status: 400 }
      );
    }

    if (
      validation.data.status === "published" &&
      validation.data.fields.length === 0
    ) {
      return NextResponse.json(
        {
          success: false,
          message: "Add at least one dynamic field before publishing.",
        },
        { status: 400 }
      );
    }

    await connectDB();

    const template = await CertificateTemplate.findById(templateId);

    if (!template) {
      return NextResponse.json(
        { success: false, message: "Template not found." },
        { status: 404 }
      );
    }

    template.fields = validation.data.fields;

    if (validation.data.status) {
      template.status = validation.data.status;
    }

    await template.save();

    return NextResponse.json({
      success: true,
      message:
        template.status === "published"
          ? "Certificate design saved and published successfully."
          : "Certificate design saved successfully.",
      template: {
        _id: template._id.toString(),
        name: template.name,
        fields: template.fields,
        status: template.status,
      },
    });
  } catch (error) {
    console.error("Certificate template PATCH error:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Unable to save certificate design.",
      },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  context: RouteContext
) {
  let newFileId: mongoose.Types.ObjectId | null = null;
  let bucket: GridFSBucket | null = null;

  try {
    const admin = await getAuthenticatedAdmin();

    if (!admin) {
      return NextResponse.json(
        { success: false, message: "Unauthorized." },
        { status: 401 }
      );
    }

    const { templateId } = await context.params;

    if (!mongoose.isValidObjectId(templateId)) {
      return NextResponse.json(
        { success: false, message: "Invalid template ID." },
        { status: 400 }
      );
    }

    await connectDB();

    const template = await CertificateTemplate.findById(templateId);

    if (!template) {
      return NextResponse.json(
        { success: false, message: "Template not found." },
        { status: 404 }
      );
    }

    const formData = await request.formData();
    const rawName = formData.get("name");
    const rawFile = formData.get("file");

    if (rawName !== null) {
      const nameResult = nameSchema.safeParse(rawName);
      if (!nameResult.success) {
        return NextResponse.json(
          { success: false, message: "Enter a valid template name (2-150 characters)." },
          { status: 400 }
        );
      }
      template.name = nameResult.data;
    }

    const oldFileId = template.fileId;

    if (rawFile instanceof File && rawFile.size > 0) {
      if (rawFile.size > MAX_FILE_SIZE) {
        return NextResponse.json(
          {
            success: false,
            message: "File must be no larger than 20 MB.",
          },
          { status: 400 }
        );
      }

      if (!ALLOWED_TYPES.includes(rawFile.type)) {
        return NextResponse.json(
          {
            success: false,
            message: "Only PDF, PNG and JPEG files are supported.",
          },
          { status: 400 }
        );
      }

      const buffer = Buffer.from(await rawFile.arrayBuffer());
      bucket = await getBucket();

      newFileId = await uploadBuffer(
        bucket,
        buffer,
        rawFile.name,
        rawFile.type
      );

      template.fileId = newFileId;
      template.fileName = rawFile.name;
      template.mimeType = rawFile.type;
      template.fileSize = rawFile.size;
    }

    await template.save();

    if (newFileId && bucket && oldFileId) {
      try {
        await bucket.delete(oldFileId);
      } catch (cleanupError) {
        console.error("Old template file cleanup error:", cleanupError);
      }
    }

    return NextResponse.json({
      success: true,
      message: "Certificate template updated successfully.",
      template: {
        _id: template._id.toString(),
        name: template.name,
        fileName: template.fileName,
        mimeType: template.mimeType,
        fileSize: template.fileSize,
        status: template.status,
      },
    });
  } catch (error) {
    console.error("Certificate template PUT error:", error);

    if (newFileId && bucket) {
      try {
        await bucket.delete(newFileId);
      } catch (cleanupError) {
        console.error("New template file rollback error:", cleanupError);
      }
    }

    return NextResponse.json(
      {
        success: false,
        message: "Unable to update certificate template.",
      },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  context: RouteContext
) {
  try {
    const admin = await getAuthenticatedAdmin();

    if (!admin) {
      return NextResponse.json(
        { success: false, message: "Unauthorized." },
        { status: 401 }
      );
    }

    const { templateId } = await context.params;

    if (!mongoose.isValidObjectId(templateId)) {
      return NextResponse.json(
        { success: false, message: "Invalid template ID." },
        { status: 400 }
      );
    }

    await connectDB();

    const template = await CertificateTemplate.findById(templateId);

    if (!template) {
      return NextResponse.json(
        { success: false, message: "Template not found." },
        { status: 404 }
      );
    }

    const bucket = await getBucket();

    try {
      await bucket.delete(template.fileId);
    } catch (fileError) {
      console.error("GridFS template delete warning:", fileError);
    }

    await template.deleteOne();

    return NextResponse.json({
      success: true,
      message: "Certificate template deleted successfully.",
    });
  } catch (error) {
    console.error("Certificate template DELETE error:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Unable to delete certificate template.",
      },
      { status: 500 }
    );
  }
}
