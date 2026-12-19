const jwt = require('jsonwebtoken');
const dotenv = require('dotenv');
const Admin = require('../models/Admin');
const User = require('../models/User');

dotenv.config();

const auth = (req, res, next) => {
  const token = req.header('x-auth-token');

  if (!token) {
    return res.status(401).json({ message: 'No token, authorization denied' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    res.status(401).json({ message: 'Token is not valid' });
  }
};

const adminOnly = async (req, res, next) => {
  if (!req.user || !req.user.id) {
    return res.status(403).json({ message: 'Admin access required' });
  }

  try {
    const admin = await Admin.findById(req.user.id).select('_id');
    if (!admin) {
      return res.status(403).json({ message: 'Admin access required' });
    }

    req.admin = admin;
    return next();
  } catch (err) {
    return res.status(500).json({ message: 'Unable to verify administrator access' });
  }
};

const resolveIdentity = async (req, res, next) => {
  if (!req.user || !req.user.id) {
    return res.status(403).json({ message: 'Account identity is unavailable' });
  }

  try {
    const [admin, user] = await Promise.all([
      Admin.findById(req.user.id),
      User.findById(req.user.id)
    ]);

    if (admin && !user) {
      req.identity = { id: admin._id, model: 'Admin', account: admin };
    } else if (user && !admin) {
      req.identity = { id: user._id, model: 'User', account: user };
    } else if (admin && user && req.user.email) {
      const email = req.user.email.toLowerCase();
      const adminMatches = admin.email?.toLowerCase() === email;
      const userMatches = user.email?.toLowerCase() === email;

      if (adminMatches !== userMatches) {
        const account = adminMatches ? admin : user;
        req.identity = {
          id: account._id,
          model: adminMatches ? 'Admin' : 'User',
          account
        };
      }
    }

    if (!req.identity) {
      return res.status(403).json({ message: 'Account identity is ambiguous or unavailable' });
    }

    return next();
  } catch (err) {
    return res.status(500).json({ message: 'Unable to verify account identity' });
  }
};

module.exports = auth;
module.exports.adminOnly = adminOnly;
module.exports.resolveIdentity = resolveIdentity;