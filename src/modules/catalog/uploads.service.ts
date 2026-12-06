import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { productImageUploadSchema, UploadDto } from '@zawyehtoo/shared';
import type { z } from 'zod';
import { config } from '../../config';
import { auth } from '../../common/context';
import { AppError } from '../../common/errors';
import { imageUrl } from './catalog.service';

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
const EXPIRES_IN = 300;

/** Presigned S3 PUT URLs: the browser uploads straight to S3 (Technical Plan §1.1, P4). */
@Injectable()
export class UploadsService {
  private readonly s3 = config.S3_BUCKET
    ? // MinIO and most S3-compatible stores ignore the region, but the SDK needs one.
      new S3Client({ region: config.AWS_REGION ?? 'us-east-1', endpoint: config.S3_ENDPOINT, forcePathStyle: !!config.S3_ENDPOINT })
    : null;

  async productImage(input: z.output<typeof productImageUploadSchema>): Promise<UploadDto> {
    if (!this.s3 || !config.S3_PUBLIC_URL) {
      throw new AppError('UPLOADS_NOT_CONFIGURED', 'Image uploads are not set up on this server yet');
    }
    const imageKey = `products/${auth().orgId}/${randomUUID()}.${EXT[input.contentType]}`;
    const uploadUrl = await getSignedUrl(
      this.s3,
      new PutObjectCommand({
        Bucket: config.S3_BUCKET,
        Key: imageKey,
        ContentType: input.contentType,
        ContentLength: input.size, // signed, so S3 rejects a different size
      }),
      { expiresIn: EXPIRES_IN },
    );
    return { uploadUrl, imageKey, imageUrl: imageUrl(imageKey)!, expiresIn: EXPIRES_IN };
  }
}
