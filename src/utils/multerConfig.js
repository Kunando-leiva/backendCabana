import multer from 'multer';
import { GridFSBucket } from 'mongodb';
import mongoose from 'mongoose';

// Configuración mejorada de Multer
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const allowedTypes = ['image/jpeg', 'image/jfif', 'image/pjpeg', 'image/png', 'image/webp'];
  const allowedExtensions = ['.jpeg', '.jpg', '.jfif', '.png', '.webp'];
  
  // Normalizar la extensión real del nombre del archivo.
  // extname evita falsos positivos/negativos del antiguo slice(-5)
  // y trim contempla nombres que llegan con espacios finales.
  const originalName = String(file.originalname || '').trim();
  const extension = originalName.match(/\.[^.]+$/)?.[0]?.toLowerCase() || '';

  // Validar MIME y extensión: ambos deben corresponder a un formato permitido.
  if (!allowedTypes.includes(file.mimetype)) {
    const error = new Error('Formato no permitido. Usá imágenes JPEG/JFIF, PNG o WEBP.');
    error.status = 400;
    return cb(error, false);
  }

  if (!allowedExtensions.includes(extension)) {
    const error = new Error(`Extensión no permitida (${extension || 'sin extensión'}). Usá JPG, JPEG, JFIF, PNG o WEBP.`);
    error.status = 400;
    return cb(error, false);
  }
  
  cb(null, true);
};

// Exporta Multer configurado
export const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
    files: 10 // Máximo 10 archivos
  }
});

// Middleware para GridFS
export const handleGridFSUpload = async (req, res, next) => {
  if (!req.file) {
    console.log('Debug - Archivo recibido en GridFS:', req.file);
    return res.status(400).json({ 
      success: false, 
      error: 'No se recibió archivo para GridFS' 
    });
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const bucket = new GridFSBucket(mongoose.connection.db, {
      bucketName: 'images',
      chunkSizeBytes: 255 * 1024 // 255KB
    });

    const uploadStream = bucket.openUploadStream(req.file.originalname, {
      metadata: {
        uploadedBy: req.user._id,
        mimeType: req.file.mimetype,
        size: req.file.size
      }
    });

    req.file.id = await new Promise((resolve, reject) => {
      uploadStream.end(req.file.buffer, (err) => {
        if (err) {
          session.abortTransaction();
          reject(err);
        } else {
          resolve(uploadStream.id);
        }
      });
    });

    await session.commitTransaction();
    next();
  } catch (error) {
    await session.abortTransaction();
    console.error('Error en GridFS:', error);
    res.status(500).json({ 
      success: false,
      error: 'Error al subir a GridFS',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  } finally {
    session.endSession();
  }
};