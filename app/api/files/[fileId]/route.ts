import { createSessionClient, createAdminClient } from "@/lib/appwrite";
import { appwriteConfig } from "@/lib/appwrite/config";
import { NextRequest, NextResponse } from "next/server";
import { Query } from "node-appwrite";
import { getCurrentUser } from "@/lib/actions/user.actions";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ fileId: string }> }
) {
  try {
    // Await params (Next.js 15 requirement)
    const { fileId } = await context.params;
    const { searchParams } = new URL(request.url);
    const action = searchParams.get("action") || "view";

    // Get current user - handle no session gracefully
    let currentUser;
    try {
      currentUser = await getCurrentUser();
    } catch (error) {
      // No session - user not authenticated
      return NextResponse.json(
        { error: "Unauthorized - Please sign in to view files" },
        { status: 401 }
      );
    }

    if (!currentUser) {
      return NextResponse.json(
        { error: "Unauthorized - Please sign in" },
        { status: 401 }
      );
    }

    // Get file document from database to check permissions
    const { databases } = await createAdminClient();
    const files = await databases.listDocuments(
      appwriteConfig.databaseId,
      appwriteConfig.filesCollectionId,
      [Query.equal("bucketFileId", [fileId])]
    );

    if (files.documents.length === 0) {
      return NextResponse.json(
        { error: "File not found" },
        { status: 404 }
      );
    }

    const fileDoc = files.documents[0];

    // Parse users from JSON string (database field is string type)
    let sharedUsers = [];
    try {
      sharedUsers = typeof fileDoc.users === 'string' 
        ? JSON.parse(fileDoc.users) 
        : (Array.isArray(fileDoc.users) ? fileDoc.users : []);
    } catch (error) {
      sharedUsers = [];
    }

    // Check if user has access (is owner or in shared users list)
    const hasAccess =
      fileDoc.owner.$id === currentUser.$id ||
      sharedUsers.includes(currentUser.email);

    if (!hasAccess) {
      return NextResponse.json(
        { error: "Unauthorized - You don't have access to this file" },
        { status: 403 }
      );
    }

    // User has access, serve the file using admin client
    const { storage } = await createAdminClient();

    if (action === "download") {
      const fileBuffer = await storage.getFileDownload(
        appwriteConfig.bucketId,
        fileId
      );

      return new NextResponse(fileBuffer, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${fileDoc.name}"`,
        },
      });
    } else {
      // For view - determine content type
      const fileBuffer = await storage.getFileView(
        appwriteConfig.bucketId,
        fileId
      );

      // Map extensions to MIME types
      const mimeTypes: Record<string, string> = {
        pdf: "application/pdf",
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        gif: "image/gif",
        webp: "image/webp",
        svg: "image/svg+xml",
        mp4: "video/mp4",
        webm: "video/webm",
        mp3: "audio/mpeg",
        wav: "audio/wav",
      };

      const contentType = mimeTypes[fileDoc.extension.toLowerCase()] || "application/octet-stream";

      return new NextResponse(fileBuffer, {
        headers: {
          "Content-Type": contentType,
          "Content-Disposition": `inline; filename="${fileDoc.name}"`,
        },
      });
    }
  } catch (error: any) {
    console.error("File access error:", error);
    return NextResponse.json(
      { error: "Unauthorized or file not found" },
      { status: 401 }
    );
  }
}
