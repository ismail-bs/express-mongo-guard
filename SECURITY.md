# Security policy

The newest version gets security fixes.

Please do not open a public issue for a security problem. On the
[repository page](https://github.com/ismail-bs/express-mongo-guard) open **Security → Report a
vulnerability**, and include the request, the options and the versions.

In scope: a request that leaves a key starting with `$`, or containing a dot, in the checked parts of
the request; a changed value; a request within the default body limits of Express that
makes the guard very slow or crashes the process.

Out of scope: the limits listed in the README under "What it does not do".
