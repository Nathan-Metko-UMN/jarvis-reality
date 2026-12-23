// Loaded as text into the decoder workers, in front of emscripten's glue code.
// embind compiles its call wrappers with `new Function`, which the app's Content Security Policy forbids.
// The code it generates only ever has two shapes, so this builds the same wrappers as ordinary closures.
;(() => {
  const Native = self.Function;

  /** `return function (obj, func, destructorsRef, args) {...}`: C++ calling a JavaScript value. */
  const methodCaller = (body) => (retType, ...rest) => {
    const offsets = [...body.matchAll(/readValueFromPointer\(args(?:\+(\d+))?\)/g)].map((m) => Number(m[1] ?? 0));
    const types = rest.slice(0, offsets.length), toHandle = rest[offsets.length];
    const construct = body.includes('new func('), bound = body.includes('func.call(obj');
    return (obj, func, destructorsRef, args) => {
      const a = types.map((t, i) => t.readValueFromPointer(args + offsets[i]));
      const rv = construct ? new func(...a) : bound ? func.call(obj, ...a) : func.call(...a);
      if (toHandle) return toHandle(retType, destructorsRef, rv);
    };
  };

  /** `return function (arg0, arg1) {...}`: JavaScript calling an exported C++ function or method. */
  const invokerFactory = (names, body) => {
    const method = body.includes('var thisWired'), stack = body.includes('var destructors = []'), returns = body.includes('var ret = ');
    const count = names.filter((n) => /^argType\d+$/.test(n)).length, strict = body.includes('arguments.length !==');
    const dtorSlots = names.slice(7 + count).map((n) => (n.startsWith('thisWired') ? 1 : Number(/^arg(\d+)Wired_dtor$/.exec(n)[1]) + (method ? 2 : 1)));
    return (humanName, throwBindingError, invoker, fn, runDestructors, retType, classParam, ...rest) => function (...args) {
      if (strict && args.length !== count) throwBindingError(`function ${humanName} called with ${args.length} arguments, expected ${count}`);
      const destructors = stack ? [] : null, wired = [fn];
      if (method) wired.push(classParam.toWireType(destructors, this));
      for (let i = 0; i < count; i++) wired.push(rest[i].toWireType(destructors, args[i]));
      const rv = invoker(...wired);
      if (stack) runDestructors(destructors);
      else for (let i = 0; i < dtorSlots.length; i++) rest[count + i](wired[dtorSlots[i]]);
      if (returns) return retType.fromWireType(rv);
    };
  };

  const Shim = function (...params) {
    const body = String(params.at(-1) ?? ''), names = params.slice(0, -1);
    if (body.startsWith('return function (obj, func, destructorsRef, args)')) return methodCaller(body);
    if (names[0] === 'humanName' && names[6] === 'classParam') return invokerFactory(names, body);
    if (body === 'return this') return () => self;
    return Native(...params);
  };
  Shim.prototype = Native.prototype;
  Object.defineProperty(Shim, Symbol.hasInstance, { value: (f) => typeof f === 'function' });
  self.Function = Shim;
})();
