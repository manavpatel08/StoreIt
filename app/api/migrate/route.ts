import { migrateFileUrls } from "@/lib/actions/file.actions";
import { NextResponse } from "next/server";

export async function GET() {
  try {
    const result = await migrateFileUrls();
    
    return NextResponse.json({
      message: `Migration completed. Updated ${result.updated} files.`,
      ...result
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: "Migration failed", details: error.message },
      { status: 500 }
    );
  }
}
