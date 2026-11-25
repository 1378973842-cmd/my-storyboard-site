export function validateLibraryAssetId(assetId: unknown): string {
  const id = String(assetId || '').trim();
  if (!id) throw new Error('import_library_asset_node 需要素材库 assetId。');
  if (/^https?:\/\//i.test(id) || id.includes('..')) {
    throw new Error('import_library_asset_node 只接受素材库 assetId，不接受外部 URL 或路径。');
  }
  return id;
}

export function validateLibraryAssetSource(assetId: unknown, url: unknown): { assetId: string; url: string } {
  const id = validateLibraryAssetId(assetId);
  const assetUrl = String(url || '').trim();
  if (!assetUrl.startsWith('/uploads/')) {
    throw new Error('该素材不是已验证的本地 /uploads 资产，已拒绝落地。');
  }
  return { assetId: id, url: assetUrl };
}
