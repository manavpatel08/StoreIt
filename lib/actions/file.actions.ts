"use server";

import { createAdminClient, createSessionClient } from "@/lib/appwrite";
import { InputFile } from "node-appwrite/file";
import { appwriteConfig } from "@/lib/appwrite/config";
import { ID, Models, Query, Permission, Role } from "node-appwrite";
import { constructFileUrl, getFileType, parseStringify } from "@/lib/utils";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/actions/user.actions";

const handleError = (error: unknown, message: string) => {
  console.log(error, message);
  throw error;
};

export const uploadFile = async ({
  file,
  ownerId,
  accountId,
  path,
}: UploadFileProps) => {
  const { storage, databases } = await createAdminClient();

  try {
    const inputFile = InputFile.fromBuffer(file, file.name);

    const bucketFile = await storage.createFile(
      appwriteConfig.bucketId,
      ID.unique(),
      inputFile,
      [
        Permission.read(Role.user(accountId)),
        Permission.update(Role.user(accountId)),
        Permission.delete(Role.user(accountId)),
      ],
    );

    const fileDocument = {
      type: getFileType(bucketFile.name).type,
      name: bucketFile.name,
      url: constructFileUrl(bucketFile.$id),
      extension: getFileType(bucketFile.name).extension,
      size: bucketFile.sizeOriginal,
      owner: ownerId,
      accountId,
      users: "[]", // JSON string for empty array (database field is string type)
      bucketFileId: bucketFile.$id,
      bucketField: "default",
    };

    const newFile = await databases
      .createDocument(
        appwriteConfig.databaseId,
        appwriteConfig.filesCollectionId,
        ID.unique(),
        fileDocument,
      )
      .catch(async (error: unknown) => {
        await storage.deleteFile(appwriteConfig.bucketId, bucketFile.$id);
        handleError(error, "Failed to create file document");
      });

    revalidatePath(path);
    return parseStringify(newFile);
  } catch (error) {
    handleError(error, "Failed to upload file");
  }
};

const createQueries = (
  currentUser: Models.Document,
  types: string[],
  searchText: string,
  sort: string,
  limit?: number,
) => {
  const queries = [
    Query.or([
      Query.equal("owner", [currentUser.$id]),
      Query.contains("users", [currentUser.email]),
    ]),
  ];

  if (types.length > 0) queries.push(Query.equal("type", types));
  if (searchText) queries.push(Query.contains("name", searchText));
  if (limit) queries.push(Query.limit(limit));

  if (sort) {
    const [sortBy, orderBy] = sort.split("-");

    queries.push(
      orderBy === "asc" ? Query.orderAsc(sortBy) : Query.orderDesc(sortBy),
    );
  }

  return queries;
};

export const getFiles = async ({
  types = [],
  searchText = "",
  sort = "$createdAt-desc",
  limit,
}: GetFilesProps) => {
  try {
    const { databases } = await createSessionClient();

    const currentUser = await getCurrentUser();

    if (!currentUser) throw new Error("User not found");

    const queries = createQueries(currentUser, types, searchText, sort, limit);

    const files = await databases.listDocuments(
      appwriteConfig.databaseId,
      appwriteConfig.filesCollectionId,
      queries,
    );

    // Transform URLs to use API route format
    const transformedFiles = files.documents.map(file => {
      let url = file.url;
      
      // Handle full URLs (http://localhost:3000/api/files/...)
      if (url.startsWith('http://') || url.startsWith('https://')) {
        url = url.replace(/^https?:\/\/[^\/]+/, '');
      }
      
      // Handle old Appwrite URLs (/v1/storage/buckets/.../files/.../view)
      if (url.includes('/v1/storage/buckets/')) {
        const fileIdMatch = url.match(/\/files\/([^\/]+)\//);
        if (fileIdMatch && fileIdMatch[1]) {
          url = `/api/files/${fileIdMatch[1]}?action=view`;
        }
      }
      
      // Parse users from JSON string (database field is string type)
      let users = [];
      try {
        users = typeof file.users === 'string' ? JSON.parse(file.users) : (Array.isArray(file.users) ? file.users : []);
      } catch (error) {
        users = [];
      }
      
      return {
        ...file,
        url,
        users
      };
    });

    console.log({ files: transformedFiles });
    return parseStringify({ ...files, documents: transformedFiles });
  } catch (error) {
    handleError(error, "Failed to get files");
  }
};


export const renameFile = async ({
  fileId,
  name,
  extension,
  path,
}: RenameFileProps) => {
  const { databases } = await createAdminClient();

  try {
    const newName = `${name}.${extension}`;
    const updatedFile = await databases.updateDocument(
      appwriteConfig.databaseId,
      appwriteConfig.filesCollectionId,
      fileId,
      {
        name: newName,
      },
    );

    revalidatePath(path);
    return parseStringify(updatedFile);
  } catch (error) {
    handleError(error, "Failed to rename file");
  }
};

export const updateFileUsers = async ({
  fileId,
  emails,
  path,
}: UpdateFileUsersProps) => {
  const { databases, storage } = await createAdminClient();

  try {
    // Get the file document to get bucketFileId and accountId
    const fileDoc = await databases.getDocument(
      appwriteConfig.databaseId,
      appwriteConfig.filesCollectionId,
      fileId,
    );

    // Update database with shared user emails as JSON string
    const updatedFile = await databases.updateDocument(
      appwriteConfig.databaseId,
      appwriteConfig.filesCollectionId,
      fileId,
      {
        users: JSON.stringify(emails), // Database field is string type, store as JSON
      },
    );

    // Update storage file permissions to include shared users
    // Note: This requires getting user IDs from emails
    // For now, we'll rely on the API route to check database permissions
    // Appwrite storage permissions work with user IDs, not emails

    revalidatePath(path);
    return parseStringify(updatedFile);
  } catch (error) {
    handleError(error, "Failed to update file users");
  }
};

export const deleteFile = async ({
  fileId,
  bucketFileId,
  path,
}: DeleteFileProps) => {
  const { databases, storage } = await createAdminClient();

  try {
    const deletedFile = await databases.deleteDocument(
      appwriteConfig.databaseId,
      appwriteConfig.filesCollectionId,
      fileId,
    );

    if (deletedFile) {
      await storage.deleteFile(appwriteConfig.bucketId, bucketFileId);
    }

    revalidatePath(path);
    return parseStringify({ status: "success" });
  } catch (error) {
    handleError(error, "Failed to rename file");
  }
};

// ============================== TOTAL FILE SPACE USED
export async function getTotalSpaceUsed() {
  try {
    const { databases } = await createSessionClient();
    const currentUser = await getCurrentUser();
    if (!currentUser) throw new Error("User is not authenticated.");

    const files = await databases.listDocuments(
      appwriteConfig.databaseId,
      appwriteConfig.filesCollectionId,
      [Query.equal("owner", [currentUser.$id])],
    );

    const totalSpace = {
      image: { size: 0, latestDate: "" },
      document: { size: 0, latestDate: "" },
      video: { size: 0, latestDate: "" },
      audio: { size: 0, latestDate: "" },
      other: { size: 0, latestDate: "" },
      used: 0,
      all: 2 * 1024 * 1024 * 1024 /* 2GB available bucket storage */,
    };

    files.documents.forEach((file) => {
      const fileType = file.type as FileType;
      totalSpace[fileType].size += file.size;
      totalSpace.used += file.size;

      if (
        !totalSpace[fileType].latestDate ||
        new Date(file.$updatedAt) > new Date(totalSpace[fileType].latestDate)
      ) {
        totalSpace[fileType].latestDate = file.$updatedAt;
      }
    });

    return parseStringify(totalSpace);
  } catch (error) {
    handleError(error, "Error calculating total space used:, ");
  }
}

// ============================== MIGRATE OLD URLS
// Run this once to update old Appwrite URLs to new API route format
export const migrateFileUrls = async () => {
  const { databases } = await createAdminClient();

  try {
    const files = await databases.listDocuments(
      appwriteConfig.databaseId,
      appwriteConfig.filesCollectionId,
      [Query.limit(100)]
    );

    let updated = 0;
    
    for (const file of files.documents) {
      // Check if URL needs migration (old Appwrite URL format)
      if (file.url.includes('/v1/storage/buckets/')) {
        const fileIdMatch = file.url.match(/\/files\/([^\/]+)\//);
        if (fileIdMatch && fileIdMatch[1]) {
          const newUrl = constructFileUrl(fileIdMatch[1]);
          
          await databases.updateDocument(
            appwriteConfig.databaseId,
            appwriteConfig.filesCollectionId,
            file.$id,
            { url: newUrl }
          );
          
          updated++;
          console.log(`Updated ${file.name}: ${file.url} -> ${newUrl}`);
        }
      }
    }

    return { success: true, updated };
  } catch (error) {
    handleError(error, "Failed to migrate file URLs");
    return { success: false, updated: 0 };
  }
};

