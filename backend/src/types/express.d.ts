// Adds the authenticated user to Express's Request type.
// Set ONLY by the requireAuth middleware from a verified JWT.
declare global {
  namespace Express {
    interface Request {
      user?: { id: string };
    }
  }
}

export {};
