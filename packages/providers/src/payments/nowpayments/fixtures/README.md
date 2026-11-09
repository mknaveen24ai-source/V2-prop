Synthetic fixtures. `synthetic-ipn.body.txt` was written by hand for unit tests. It is NOT a captured
NOWPayments callback: no live signature, serialization or field-set compatibility is proven by it.
It contains nested objects, an array of objects, a trailing-zero number token (9.00, 0.00010000), a
10-digit integer id, non-ASCII text and a slash so the three signature profiles produce different
canonical strings. Signatures are computed inside the tests by an independent helper.
