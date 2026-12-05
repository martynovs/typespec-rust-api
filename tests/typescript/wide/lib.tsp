/** Types of a library: a namespace of its own, which the service's is not, so nothing here is written before an operation asks for it. */
namespace Lib;

model Seed { v: string }
model Twig { kids: Bud[] }
union Bud { seed: Seed, twig: Twig }
