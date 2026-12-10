import { Router } from 'express';
import multer from 'multer';
import * as docs from '../controllers/document.controller';
import { requireAuth } from '../middleware/auth';
import { uploadLimiter } from '../middleware/rate-limit';
import { uploadLimits } from '../services/document/document.service';

// Files are held in memory only long enough to hash, check and store them.
const upload = multer({ storage: multer.memoryStorage(), limits: uploadLimits() });

export const documentRouter = Router();
documentRouter.use(requireAuth);

documentRouter.get('/', docs.list);
documentRouter.post('/', uploadLimiter, upload.array('files'), docs.upload);
documentRouter.get('/:id', docs.get);
documentRouter.post('/:id/versions', uploadLimiter, upload.single('file'), docs.addVersion);
documentRouter.get('/:id/file', docs.file);
documentRouter.delete('/:id', docs.remove);
