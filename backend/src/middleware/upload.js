const multer = require('multer');
const path = require('path');
const config = require('../config');

const storage = multer.memoryStorage(); // process in-memory, sharp will write to disk

const fileFilter = (req, file, cb) => {
  const allowed = /jpeg|jpg|png|gif|webp|heic|heif/i;
  const ext = path.extname(file.originalname).toLowerCase().replace('.', '');
  if (allowed.test(ext) || allowed.test(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only image files are accepted'), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB raw max before conversion
});

module.exports = upload;
