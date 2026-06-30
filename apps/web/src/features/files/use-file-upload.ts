import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { UploadResponseDto } from '@efy/shared';

export interface UploadInput {
  workspaceId: string;
  relativePath: string;
  file: File;
}

/**
 * XHR 上传 · 支持 progress 回调(fetch 不直接给 onprogress)。
 * 失败抛 Error,成功 resolve UploadResponseDto。
 */
function uploadWithProgress(
  input: UploadInput,
  onProgress: (loaded: number, total: number) => void,
): Promise<UploadResponseDto> {
  return new Promise((resolve, reject) => {
    const sp = new URLSearchParams();
    sp.set('workspaceId', input.workspaceId);
    sp.set('relativePath', input.relativePath);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/files/upload?${sp.toString()}`);
    xhr.withCredentials = true;

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded, e.total);
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as UploadResponseDto);
        } catch (err) {
          reject(new Error(`upload OK but parse failed: ${(err as Error).message}`));
        }
      } else {
        let body: unknown = xhr.responseText;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          /* ignore */
        }
        const msg =
          body && typeof body === 'object' && 'message' in body
            ? String((body as { message: unknown }).message)
            : `HTTP ${xhr.status}`;
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error('network error'));
    xhr.onabort = () => reject(new Error('upload aborted'));

    const form = new FormData();
    form.append('file', input.file, input.file.name);
    xhr.send(form);
  });
}

export function useFileUpload() {
  const qc = useQueryClient();
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);

  const mutation = useMutation({
    mutationFn: (input: UploadInput) =>
      uploadWithProgress(input, (loaded, total) => setProgress({ loaded, total })),
    onSuccess: (_data, input) => {
      qc.invalidateQueries({ queryKey: ['files', input.workspaceId] });
      qc.invalidateQueries({ queryKey: ['workspaces', input.workspaceId, 'tree'] });
      qc.invalidateQueries({ queryKey: ['workspaces', input.workspaceId, 'storage-usage'] });
    },
    onSettled: () => {
      // 留 200ms 给用户看到 100%,然后清
      setTimeout(() => setProgress(null), 200);
    },
  });

  return { ...mutation, progress };
}
