export async function handleStock(request, env) {
  try {
    const { results } = await env.DB
      .prepare("SELECT id, nombre, precio, url, imagen, existencias FROM stock")
      .all();

    return Response.json(results);
  } catch (err) {
	  console.log(err);
    return Response.json(
      { error: "Error consultando stock", detalle: err.message },
      { status: 500 }
    );
  }
}
