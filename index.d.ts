declare namespace mongoGuard {
  /** The part of the request in which a forbidden key was found. */
  export type RequestPart = 'body' | 'params' | 'headers' | 'query';

  export interface SanitizeOptions {
    /**
     * Rename forbidden keys with this text instead of removing them: with `'_'`, `$ne`
     * becomes `_ne`, and every dot in the key is replaced too. A text that is forbidden itself
     * is ignored, and the key is removed. When the new name is already taken, the key is removed.
     */
    replaceWith?: string;
    /** Allow keys that contain a dot, such as `address.city`. Default: `false`. */
    allowDots?: boolean;
    /** Change nothing, only report through `onSanitize`. Default: `false`. */
    dryRun?: boolean;
  }

  export interface Options extends SanitizeOptions {
    /** Called once for each part of a request in which a forbidden key was found. */
    onSanitize?: (found: { req: any; key: RequestPart }) => void;
  }

  export type Middleware = (req: any, res: any, next: (error?: any) => void) => void;

  /**
   * Removes forbidden keys from objects and arrays, in place, and returns the same object.
   * Use it for data that Express does not parse, such as a WebSocket message.
   *
   * @param target - The data to clean. Text, numbers and binary data are returned as they are.
   * @returns The same object, not a copy.
   * @throws TypeError when an option is wrong, or when a forbidden key is on a frozen object.
   * @example
   * const message = sanitize(JSON.parse(text));
   * @since 1.0.0
   */
  export function sanitize<T>(target: T, options?: SanitizeOptions): T;

  /**
   * Tells whether an object contains a forbidden key. Changes nothing.
   *
   * @param allowDots - Accept keys that contain a dot. Default: `false`.
   * @returns `true` when a forbidden key was found at any depth.
   * @example
   * has({ age: { $gt: 1 } }); // true
   * @since 1.0.0
   */
  export function has(target: unknown, allowDots?: boolean): boolean;

  const create: (options?: Options) => Middleware;
  export { create as mongoGuard };
  export { mongoGuard as default };
}

/**
 * Creates the middleware. Add it after the body parsers and before the routes.
 *
 * @returns The middleware for `app.use()` or for one route.
 * @throws TypeError when an option is unknown or has the wrong type.
 * @example
 * app.use(express.json());
 * app.use(mongoGuard());
 * @since 1.0.0
 */
declare function mongoGuard(options?: mongoGuard.Options): mongoGuard.Middleware;

export = mongoGuard;
