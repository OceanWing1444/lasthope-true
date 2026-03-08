import jwt from 'jsonwebtoken'
import { config } from '../config.js'
import { db } from '../db/sqlite.js'

export function signAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user.id),
      role: user.role,
      email: user.email
    },
    config.jwtSecret,
    { expiresIn: '12h' }
  )
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || ''
  const [, token] = header.split(' ')

  if (!token) {
    return res.status(401).json({ error: 'Missing bearer token' })
  }

  try {
    const payload = jwt.verify(token, config.jwtSecret)
    const user = db
      .prepare('SELECT id, email, role, created_at FROM users WHERE id = ? LIMIT 1')
      .get(payload.sub)

    if (!user) {
      return res.status(401).json({ error: 'Invalid token subject' })
    }

    req.user = user
    return next()
  } catch (error) {
    return res.status(401).json({ error: 'Invalid or expired token' })
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' })
  }
  return next()
}
